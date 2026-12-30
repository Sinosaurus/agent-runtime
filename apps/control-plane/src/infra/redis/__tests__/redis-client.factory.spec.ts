import { parseApplicationConfig } from '@nova-cbb/config';
import { Cluster, Redis } from 'ioredis';
import { createRedisClient } from '../redis.module';

jest.mock('ioredis', () => ({
  Cluster: jest.fn(() => ({ kind: 'cluster' })),
  Redis: jest.fn(() => ({ kind: 'single' })),
}));

describe('createRedisClient', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates a cluster client from Apollo YAML nodes by default', () => {
    const config = parseApplicationConfig({
      redis: {
        nodes: [
          { host: 'redis-0.internal', port: 6379 },
          { host: 'redis-1.internal', port: 6380 },
        ],
      },
    });

    expect(createRedisClient(config.redis)).toEqual({ kind: 'cluster' });
    expect(Cluster).toHaveBeenCalledWith(config.redis.nodes, {
      enableReadyCheck: true,
      redisOptions: { enableReadyCheck: true, maxRetriesPerRequest: 2 },
    });
    expect(Redis).not.toHaveBeenCalled();
  });

  it('creates a standalone client only when Apollo explicitly selects single mode', () => {
    const config = parseApplicationConfig({
      redis: { mode: 'single', url: 'redis://standalone.internal:6379' },
    });

    expect(createRedisClient(config.redis)).toEqual({ kind: 'single' });
    expect(Redis).toHaveBeenCalledWith('redis://standalone.internal:6379', {
      enableReadyCheck: true,
      maxRetriesPerRequest: 2,
    });
    expect(Cluster).not.toHaveBeenCalled();
  });

  it('passes Apollo cluster authentication and TLS to every discovered node', () => {
    const config = parseApplicationConfig({
      redis: {
        nodes: [{ host: 'redis.internal', port: 6379 }],
        username: 'app-user',
        password: 'secret',
        tls: true,
      },
    });

    createRedisClient(config.redis);

    expect(Cluster).toHaveBeenCalledWith(config.redis.nodes, {
      enableReadyCheck: true,
      redisOptions: {
        enableReadyCheck: true,
        maxRetriesPerRequest: 2,
        password: 'secret',
        tls: {},
        username: 'app-user',
      },
    });
  });

  it('does not create a client when Redis is explicitly disabled in Apollo', () => {
    const config = parseApplicationConfig({ redis: { enabled: false } });

    expect(createRedisClient(config.redis)).toBeNull();
    expect(Cluster).not.toHaveBeenCalled();
    expect(Redis).not.toHaveBeenCalled();
  });
});
