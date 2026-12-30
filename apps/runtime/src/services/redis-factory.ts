import { Cluster, Redis, type RedisOptions } from 'ioredis';
import type { AppConfig } from '../config.js';
import { logJson } from '../utils/logger.js';

export type RedisClientLike = Redis | Cluster;

function parseClusterNodes(raw: string): Array<{ host: string; port: number }> {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [host, portStr] = entry.split(':');
      return { host, port: Number(portStr || 6379) };
    });
}

/**
 * 统一 Redis 客户端工厂：
 * - none: 单节点纯内存模式（不连接 Redis）
 * - standalone: 单机 Redis (REDIS_URL)
 * - cluster: 企业集群 Redis (REDIS_NODES="host1:6379,host2:6379,...")
 * - sentinel: 企业哨兵 Redis (REDIS_NODES + REDIS_SENTINEL_NAME)
 */
export function createRedisClient(
  cfg: Pick<
    AppConfig,
    'redisMode' | 'redisUrl' | 'redisNodes' | 'redisUsername' | 'redisPassword' | 'redisTls' | 'redisSentinelName'
  >,
  role: string,
): RedisClientLike | null {
  if (cfg.redisMode === 'none') {
    return null;
  }

  const baseOpts: RedisOptions = {
    maxRetriesPerRequest: 3,
    lazyConnect: true,
    ...(cfg.redisUsername ? { username: cfg.redisUsername } : {}),
    ...(cfg.redisPassword ? { password: cfg.redisPassword } : {}),
    ...(cfg.redisTls ? { tls: {} } : {}),
  };

  let client: RedisClientLike;

  if (cfg.redisMode === 'cluster') {
    const nodes = parseClusterNodes(cfg.redisNodes);
    if (nodes.length === 0) {
      throw new Error('REDIS_MODE=cluster requires REDIS_NODES (e.g. "node1:6379,node2:6379")');
    }
    client = new Cluster(nodes, {
      lazyConnect: true,
      redisOptions: baseOpts,
    });
  } else if (cfg.redisMode === 'sentinel') {
    const sentinels = parseClusterNodes(cfg.redisNodes);
    if (sentinels.length === 0 || !cfg.redisSentinelName) {
      throw new Error('REDIS_MODE=sentinel requires REDIS_NODES and REDIS_SENTINEL_NAME');
    }
    client = new Redis({
      ...baseOpts,
      sentinels,
      name: cfg.redisSentinelName,
    });
  } else {
    // standalone
    if (!cfg.redisUrl) {
      throw new Error('REDIS_MODE=standalone requires REDIS_URL');
    }
    client = new Redis(cfg.redisUrl, baseOpts);
  }

  client.on('error', (err: Error) => {
    logJson('error', 'redis client error', { role, mode: cfg.redisMode, error: err.message });
  });

  return client;
}
