import {
  Inject,
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { randomUUID } from 'node:crypto';
import { REDIS, type RedisClient } from './redis.constants';

const NULL_SENTINEL = '__NOVA_CACHE_NULL__';
const DEFAULT_TTL_SECONDS = 300;
const DEFAULT_NULL_TTL_SECONDS = 30;
const DEFAULT_JITTER_RATIO = 0.1;
/** 行业 BigKey 告警阈值：单个缓存值超过 64KB 时记录告警，提醒改存 MinIO / PG */
const BIG_VALUE_WARN_BYTES = 64 * 1024;

/** 原子校验锁归属并释放的 Lua 脚本，防止慢任务误删他人已重新获取的锁 */
const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export interface CacheSetOptions {
  /** 基础过期时间（秒），默认 300s */
  ttlSeconds?: number;
  /** TTL 随机抖动比例（0~0.5），默认 0.1（±10%），用于防缓存雪崩 */
  jitterRatio?: number;
  /** 业务命名空间（如 "doc"、"dict"），自动拼成 <appName>:cache:<namespace>:<key> */
  namespace?: string;
  /** 显式版本号（如 1 / "v2"），用于数据结构升级时零停机隔离旧缓存 */
  version?: string | number;
  /** 是否动态读取该 namespace 的 O(1) 版本号（配合 bumpNamespaceVersion 实现瞬间全量失效） */
  useNamespaceVersion?: boolean;
  /** 关联标签，用于 Cluster 安全的按 Tag 批量失效 */
  tags?: string[];
}

export interface CacheGetOrSetOptions extends CacheSetOptions {
  /** 当回源返回 null / undefined 时是否写入短 TTL 空值哨兵以防缓存穿透（默认 true） */
  cacheNull?: boolean;
  /** 空值哨兵过期时间（秒），默认 30s */
  nullTtlSeconds?: number;
  /** 是否强制跳过缓存直接回源并刷新缓存 */
  forceRefresh?: boolean;
}

export interface CacheWarmupTask {
  name: string;
  run: () => Promise<void>;
}

export interface DistributedLockResult<T> {
  acquired: boolean;
  value?: T;
}

/**
 * 行业标准通用 Redis 缓存服务：
 * - Cache-Aside（get / set / getOrSet）
 * - 防缓存击穿：进程内 Singleflight 合并热点 Key 并发回源 + 分布式互斥锁（withDistributedLock）
 * - 防缓存穿透：空值哨兵短 TTL 缓存
 * - 防缓存雪崩：TTL 随机抖动（jitter）
 * - BigKey 告警：单值超过 64KB 自动告警，防止大对象打满 Redis 带宽与内存
 * - Cluster 安全失效：UNLINK 非阻塞删除 + Tag Set 批量失效 + O(1) Namespace 版本号全量失效
 * - 生命周期管理：OnApplicationBootstrap 预热 + OnModuleDestroy 优雅清理
 * - 透明降级：当 REDIS === null（本地独立模式或禁用）时自动回源，业务无感知
 */
@Injectable()
export class RedisCacheService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger: LoggerApi;
  private readonly keyPrefix: string;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly warmupTasks: CacheWarmupTask[] = [];
  private shuttingDown = false;

  constructor(
    @Optional() @Inject(REDIS) private readonly redis: RedisClient | null,
    appConfig: AppConfigService,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(RedisCacheService.name);
    this.keyPrefix = `${appConfig.current.app.name}:cache`;
  }

  /** 注册启动预热任务（在 onApplicationBootstrap 阶段并发执行，单任务失败不阻塞启动） */
  registerWarmup(task: CacheWarmupTask): void {
    this.warmupTasks.push(task);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.redis || this.warmupTasks.length === 0) return;

    this.logger.info('running redis cache warmup tasks', { count: this.warmupTasks.length });
    await Promise.all(
      this.warmupTasks.map(async (task) => {
        try {
          await task.run();
          this.logger.info('redis cache warmup succeeded', { task: task.name });
        } catch (error) {
          this.logger.warn('redis cache warmup failed; service continues in lazy-load mode', {
            task: task.name,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    this.inflight.clear();
  }

  buildKey(key: string, namespace?: string, version?: string | number): string {
    const cleanNs = namespace?.trim();
    const versionSegment =
      version !== undefined && String(version).trim().length > 0
        ? `:v${String(version).trim().replace(/^v/i, '')}`
        : '';
    return cleanNs
      ? `${this.keyPrefix}:${cleanNs}${versionSegment}:${key}`
      : `${this.keyPrefix}${versionSegment}:${key}`;
  }

  private buildTagKey(tag: string): string {
    return `${this.keyPrefix}:__tag__:${tag}`;
  }

  private buildNamespaceVersionKey(namespace: string): string {
    return `${this.keyPrefix}:__nsver__:${namespace.trim()}`;
  }

  private buildLockKey(lockName: string): string {
    return `${this.keyPrefix}:__lock__:${lockName}`;
  }

  private async resolveFullKey(
    key: string,
    options: Pick<CacheSetOptions, 'namespace' | 'version' | 'useNamespaceVersion'> = {},
  ): Promise<string> {
    if (options.useNamespaceVersion && options.namespace?.trim()) {
      const nsVersion = await this.getNamespaceVersion(options.namespace);
      return this.buildKey(key, options.namespace, nsVersion);
    }
    return this.buildKey(key, options.namespace, options.version);
  }

  private computeJitteredTtl(baseSeconds: number, jitterRatio = DEFAULT_JITTER_RATIO): number {
    const safeBase = Math.max(1, Math.floor(baseSeconds));
    const safeRatio = Math.max(0, Math.min(0.5, jitterRatio));
    if (safeRatio === 0) return safeBase;
    const offset = (Math.random() * 2 - 1) * safeRatio * safeBase;
    return Math.max(1, Math.round(safeBase + offset));
  }

  private async unlinkKey(fullKey: string): Promise<void> {
    if (!this.redis) return;
    const client = this.redis as RedisClient & { unlink?: (...keys: string[]) => Promise<number> };
    if (typeof client.unlink === 'function') {
      await client.unlink(fullKey);
    } else {
      await this.redis.del(fullKey);
    }
  }

  /** 读取命名空间当前逻辑版本号（未初始化时为 0，首次 bump 后变为 1，避免首次 INCR 与默认值撞号） */
  async getNamespaceVersion(namespace: string): Promise<number> {
    if (!this.redis || this.shuttingDown) return 0;
    try {
      const raw = await this.redis.get(this.buildNamespaceVersionKey(namespace));
      const parsed = raw ? Number.parseInt(raw, 10) : 0;
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    } catch {
      return 0;
    }
  }

  /**
   * O(1) 命名空间逻辑全量失效：递增版本号，无需执行 KEYS * 或批量删 Key，旧版本 Key 随 TTL 自然过期。
   */
  async bumpNamespaceVersion(namespace: string): Promise<number> {
    if (!this.redis || this.shuttingDown) return 1;
    const versionKey = this.buildNamespaceVersionKey(namespace);
    try {
      const next = await this.redis.incr(versionKey);
      this.logger.info('bumped redis cache namespace version', { namespace, version: next });
      return next;
    } catch (error) {
      this.logger.warn('failed to bump redis namespace version', {
        namespace,
        error: error instanceof Error ? error.message : String(error),
      });
      return 1;
    }
  }

  async get<T>(
    key: string,
    namespaceOrOptions?:
      | string
      | Pick<CacheSetOptions, 'namespace' | 'version' | 'useNamespaceVersion'>,
  ): Promise<{ hit: true; value: T | null } | { hit: false }> {
    if (!this.redis || this.shuttingDown) return { hit: false };
    const options =
      typeof namespaceOrOptions === 'string'
        ? { namespace: namespaceOrOptions }
        : (namespaceOrOptions ?? {});
    const fullKey = await this.resolveFullKey(key, options);
    try {
      const raw = await this.redis.get(fullKey);
      if (raw === null) return { hit: false };
      if (raw === NULL_SENTINEL) return { hit: true, value: null };
      return { hit: true, value: JSON.parse(raw) as T };
    } catch (error) {
      this.logger.warn('redis cache get failed; falling back to source', {
        key: fullKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return { hit: false };
    }
  }

  async set<T>(key: string, value: T, options: CacheSetOptions = {}): Promise<void> {
    if (!this.redis || this.shuttingDown) return;
    const fullKey = await this.resolveFullKey(key, options);
    const ttl = this.computeJitteredTtl(
      options.ttlSeconds ?? DEFAULT_TTL_SECONDS,
      options.jitterRatio,
    );
    const serialized =
      value === null || value === undefined ? NULL_SENTINEL : JSON.stringify(value);
    const byteLength = Buffer.byteLength(serialized, 'utf8');
    if (byteLength > BIG_VALUE_WARN_BYTES) {
      this.logger.warn(
        'large redis cache value detected (BigKey risk); consider storing in MinIO/PG',
        {
          key: fullKey,
          byteLength,
          thresholdBytes: BIG_VALUE_WARN_BYTES,
        },
      );
    }

    try {
      await this.redis.set(fullKey, serialized, 'EX', ttl);
      if (options.tags && options.tags.length > 0) {
        const desiredTagTtl = ttl + 60;
        await Promise.all(
          options.tags.map(async (tag) => {
            const tagKey = this.buildTagKey(tag);
            await this.redis!.sadd(tagKey, fullKey);
            const client = this.redis as RedisClient & { ttl?: (k: string) => Promise<number> };
            const currentTtl = typeof client.ttl === 'function' ? await client.ttl(tagKey) : -1;
            // 只延长不缩短 tag 集合 TTL，避免短 TTL key 把同 tag 下长 TTL key 提前脱管
            const nextTtl = currentTtl > desiredTagTtl ? currentTtl : desiredTagTtl;
            await this.redis!.expire(tagKey, nextTtl);
          }),
        );
      }
    } catch (error) {
      this.logger.warn('redis cache set failed', {
        key: fullKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Cache-Aside + Singleflight 防击穿 + 空值短 TTL 防穿透。
   */
  async getOrSet<T>(
    key: string,
    loader: () => Promise<T | null | undefined>,
    options: CacheGetOrSetOptions = {},
  ): Promise<T | null> {
    if (!options.forceRefresh) {
      const cached = await this.get<T>(key, options);
      if (cached.hit) return cached.value;
    }

    const fullKey = await this.resolveFullKey(key, options);
    const existingFlight = this.inflight.get(fullKey) as Promise<T | null> | undefined;
    if (existingFlight) return existingFlight;

    const flight = (async (): Promise<T | null> => {
      const loaded = await loader();
      const normalized = loaded === undefined ? null : loaded;

      if (normalized === null) {
        if (options.cacheNull !== false) {
          await this.set(key, null, {
            namespace: options.namespace,
            version: options.version,
            useNamespaceVersion: options.useNamespaceVersion,
            ttlSeconds: options.nullTtlSeconds ?? DEFAULT_NULL_TTL_SECONDS,
            jitterRatio: 0,
          });
        }
        return null;
      }

      await this.set(key, normalized, options);
      return normalized;
    })();

    this.inflight.set(fullKey, flight);
    try {
      return await flight;
    } finally {
      this.inflight.delete(fullKey);
    }
  }

  /** 非阻塞删除单个缓存 Key（优先使用 UNLINK 避免阻塞 Redis 主线程）。 */
  async del(
    key: string,
    namespaceOrOptions?:
      | string
      | Pick<CacheSetOptions, 'namespace' | 'version' | 'useNamespaceVersion'>,
  ): Promise<void> {
    if (!this.redis || this.shuttingDown) return;
    const options =
      typeof namespaceOrOptions === 'string'
        ? { namespace: namespaceOrOptions }
        : (namespaceOrOptions ?? {});
    const fullKey = await this.resolveFullKey(key, options);
    try {
      await this.unlinkKey(fullKey);
    } catch (error) {
      this.logger.warn('redis cache unlink failed', {
        key: fullKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Cluster 安全的按 Tag 批量失效：优先使用 SSCAN 分批读取并按 100 条分片 UNLINK，避免大集合阻塞。
   */
  async invalidateTag(tag: string): Promise<number> {
    if (!this.redis || this.shuttingDown) return 0;
    const tagKey = this.buildTagKey(tag);
    try {
      const client = this.redis as RedisClient & {
        sscan?: (
          key: string,
          cursor: string | number,
          ...args: unknown[]
        ) => Promise<[string, string[]]>;
      };
      let totalRemoved = 0;

      if (typeof client.sscan === 'function') {
        let cursor = '0';
        do {
          // oxlint-disable-next-line eslint/no-await-in-loop -- sequential SSCAN cursor iteration.
          const [nextCursor, batch] = await client.sscan(tagKey, cursor, 'COUNT', 100);
          cursor = nextCursor;
          if (batch.length > 0) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- backpressure per scan batch.
            await Promise.all(batch.map((member) => this.unlinkKey(member)));
            totalRemoved += batch.length;
          }
        } while (cursor !== '0');
      } else {
        const members = await this.redis.smembers(tagKey);
        const chunkSize = 100;
        for (let i = 0; i < members.length; i += chunkSize) {
          const chunk = members.slice(i, i + chunkSize);
          // oxlint-disable-next-line eslint/no-await-in-loop -- bounded UNLINK concurrency per chunk.
          await Promise.all(chunk.map((member) => this.unlinkKey(member)));
        }
        totalRemoved = members.length;
      }

      await this.unlinkKey(tagKey);
      return totalRemoved;
    } catch (error) {
      this.logger.warn('redis cache tag invalidation failed', {
        tag,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /**
   * 行业标准分布式互斥锁（SET NX PX + Lua 原子校验归属释放）：
   * 适用于多 Pod 热点重建、定时任务防重、RocketMQ 消费幂等保护等场景。
   * 停机阶段拒绝加锁；Redis 未启用时透明降级为直接执行。
   */
  async withDistributedLock<T>(
    lockName: string,
    ttlMs: number,
    task: () => Promise<T>,
  ): Promise<DistributedLockResult<T>> {
    if (this.shuttingDown) {
      return { acquired: false };
    }
    if (!this.redis) {
      return { acquired: true, value: await task() };
    }

    const lockKey = this.buildLockKey(lockName);
    const ownerToken = randomUUID();
    const safeTtlMs = Math.max(1_000, Math.floor(ttlMs));

    const acquired = await this.redis.set(lockKey, ownerToken, 'PX', safeTtlMs, 'NX');
    if (acquired !== 'OK') {
      return { acquired: false };
    }

    try {
      const value = await task();
      return { acquired: true, value };
    } finally {
      await this.redis.eval(RELEASE_LOCK_LUA, 1, lockKey, ownerToken).catch((error: unknown) => {
        this.logger.warn('failed to release redis distributed lock', {
          lockKey,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }
}
