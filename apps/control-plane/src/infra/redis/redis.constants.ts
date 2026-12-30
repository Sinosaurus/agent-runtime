import type { Cluster, Redis } from 'ioredis';

export const REDIS = Symbol('REDIS');

/** Redis 客户端类型：单机模式使用 Redis，集群模式使用 Cluster */
export type RedisClient = Redis | Cluster;
