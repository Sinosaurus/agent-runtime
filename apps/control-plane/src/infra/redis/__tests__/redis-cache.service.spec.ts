import { parseApplicationConfig, type AppConfigService } from '@nova-cbb/config';
import type { AppLogger, LoggerApi } from '@nova-cbb/logger';
import { RedisCacheService } from '../redis-cache.service';
import type { RedisClient } from '../redis.module';

function createMockLogger() {
  const api: LoggerApi = {
    fatal: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  };
  return { api, logger: { forContext: () => api } as unknown as AppLogger };
}

function createFakeRedis() {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const ttls = new Map<string, number>();
  return {
    kv,
    sets,
    ttls,
    client: {
      get: jest.fn(async (key: string) => kv.get(key) ?? null),
      set: jest.fn(async (key: string, val: string, ...args: unknown[]) => {
        if (args.includes('NX') && kv.has(key)) return null;
        kv.set(key, val);
        return 'OK';
      }),
      incr: jest.fn(async (key: string) => {
        const next = (Number.parseInt(kv.get(key) ?? '0', 10) || 0) + 1;
        kv.set(key, String(next));
        return next;
      }),
      del: jest.fn(async (key: string) => {
        ttls.delete(key);
        const existed = kv.delete(key) || sets.delete(key);
        return existed ? 1 : 0;
      }),
      unlink: jest.fn(async (key: string) => {
        ttls.delete(key);
        const existed = kv.delete(key) || sets.delete(key);
        return existed ? 1 : 0;
      }),
      sadd: jest.fn(async (key: string, member: string) => {
        const set = sets.get(key) ?? new Set<string>();
        set.add(member);
        sets.set(key, set);
        return 1;
      }),
      sscan: jest.fn(async (key: string) => ['0', Array.from(sets.get(key) ?? [])]),
      smembers: jest.fn(async (key: string) => Array.from(sets.get(key) ?? [])),
      ttl: jest.fn(async (key: string) => ttls.get(key) ?? -2),
      expire: jest.fn(async (key: string, seconds: number) => {
        ttls.set(key, seconds);
        return 1;
      }),
      eval: jest.fn(async (_script: string, _numKeys: number, key: string, token: string) => {
        if (kv.get(key) === token) {
          kv.delete(key);
          return 1;
        }
        return 0;
      }),
    } as unknown as RedisClient,
  };
}

describe('RedisCacheService', () => {
  const appConfig = {
    current: parseApplicationConfig({ app: { name: 'nova-rest' } }),
  } as AppConfigService;

  it('supports Cache-Aside and coalesces concurrent misses with singleflight', async () => {
    const fake = createFakeRedis();
    const { logger } = createMockLogger();
    const cache = new RedisCacheService(fake.client, appConfig, logger);
    let loaderCalls = 0;

    const loader = async () => {
      loaderCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { id: 'doc-1', title: 'APT Report' };
    };

    const [a, b] = await Promise.all([
      cache.getOrSet('doc-1', loader, { namespace: 'doc', ttlSeconds: 120 }),
      cache.getOrSet('doc-1', loader, { namespace: 'doc', ttlSeconds: 120 }),
    ]);

    expect(loaderCalls).toBe(1);
    expect(a).toEqual({ id: 'doc-1', title: 'APT Report' });
    expect(b).toEqual(a);

    const c = await cache.getOrSet('doc-1', loader, { namespace: 'doc' });
    expect(loaderCalls).toBe(1);
    expect(c).toEqual(a);
  });

  it('caches null sentinel to prevent cache penetration', async () => {
    const fake = createFakeRedis();
    const { logger } = createMockLogger();
    const cache = new RedisCacheService(fake.client, appConfig, logger);
    const loader = jest.fn().mockResolvedValue(null);

    expect(await cache.getOrSet('missing', loader, { nullTtlSeconds: 20 })).toBeNull();
    expect(await cache.getOrSet('missing', loader, { nullTtlSeconds: 20 })).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('invalidates multiple keys cleanly by tag via non-blocking UNLINK', async () => {
    const fake = createFakeRedis();
    const { logger } = createMockLogger();
    const cache = new RedisCacheService(fake.client, appConfig, logger);

    await cache.set('a', { v: 1 }, { namespace: 'doc', tags: ['tenant:t1'] });
    await cache.set('b', { v: 2 }, { namespace: 'doc', tags: ['tenant:t1'] });

    const removed = await cache.invalidateTag('tenant:t1');
    expect(removed).toBe(2);
    expect(fake.client.unlink).toHaveBeenCalledTimes(3);
    expect((await cache.get('a', 'doc')).hit).toBe(false);
    expect((await cache.get('b', 'doc')).hit).toBe(false);
  });

  it('supports O(1) namespace version invalidation and logs warning on BigKey values', async () => {
    const fake = createFakeRedis();
    const { api, logger } = createMockLogger();
    const cache = new RedisCacheService(fake.client, appConfig, logger);

    await cache.set('item-1', { v: 'old' }, { namespace: 'dict', useNamespaceVersion: true });
    expect(await cache.get('item-1', { namespace: 'dict', useNamespaceVersion: true })).toEqual({
      hit: true,
      value: { v: 'old' },
    });

    await cache.bumpNamespaceVersion('dict');
    expect(await cache.get('item-1', { namespace: 'dict', useNamespaceVersion: true })).toEqual({
      hit: false,
    });

    // BigKey warning (> 64KB)
    await cache.set('huge', 'x'.repeat(70 * 1024), { namespace: 'doc' });
    expect(api.warn).toHaveBeenCalledWith(
      expect.stringContaining('BigKey'),
      expect.objectContaining({ thresholdBytes: 64 * 1024 }),
    );
  });

  it('enforces distributed mutex lock with atomic Lua release', async () => {
    const fake = createFakeRedis();
    const { logger } = createMockLogger();
    const cache = new RedisCacheService(fake.client, appConfig, logger);

    let releaseFirst!: () => void;
    const firstLock = cache.withDistributedLock('job:parse-1', 10_000, async () => {
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      return 'done';
    });

    // Wait a tick for first lock to acquire
    await new Promise((r) => setTimeout(r, 5));
    const secondAttempt = await cache.withDistributedLock(
      'job:parse-1',
      10_000,
      async () => 'nope',
    );
    expect(secondAttempt).toEqual({ acquired: false });

    releaseFirst();
    expect(await firstLock).toEqual({ acquired: true, value: 'done' });
    expect(fake.client.eval).toHaveBeenCalledTimes(1);

    // After release, lock can be acquired again
    const thirdAttempt = await cache.withDistributedLock('job:parse-1', 10_000, async () => 'ok');
    expect(thirdAttempt).toEqual({ acquired: true, value: 'ok' });
  });

  it('degrades cleanly when redis is null', async () => {
    const { logger } = createMockLogger();
    const cache = new RedisCacheService(null, appConfig, logger);
    const warmup = jest.fn().mockResolvedValue(undefined);
    cache.registerWarmup({ name: 'dict', run: warmup });
    await cache.onApplicationBootstrap();
    expect(warmup).not.toHaveBeenCalled();

    expect(await cache.getOrSet('k1', async () => ({ ok: true }))).toEqual({ ok: true });
    expect(await cache.withDistributedLock('l1', 5000, async () => 42)).toEqual({
      acquired: true,
      value: 42,
    });
    cache.onModuleDestroy();
    // 停机期间必须拒绝执行分布式锁临界区
    expect(await cache.withDistributedLock('l1', 5000, async () => 99)).toEqual({
      acquired: false,
    });
  });

  it('never shortens tag set TTL when adding a shorter-TTL key', async () => {
    const fake = createFakeRedis();
    const { logger } = createMockLogger();
    const cache = new RedisCacheService(fake.client, appConfig, logger);

    await cache.set('long-key', { v: 1 }, { ttlSeconds: 3600, jitterRatio: 0, tags: ['org:1'] });
    await cache.set('short-key', { v: 2 }, { ttlSeconds: 30, jitterRatio: 0, tags: ['org:1'] });

    expect(fake.ttls.get('nova-rest:cache:__tag__:org:1')).toBe(3660);
  });
});
