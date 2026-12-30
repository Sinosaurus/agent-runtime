import type { ReadinessRegistry } from '@nova-cbb/platform-http';
import type { RedisClient } from '../redis.module';
import { RedisLifecycle } from '../redis.module';

describe('RedisLifecycle', () => {
  it('registers, verifies Redis and releases resources on shutdown', async () => {
    const unregister = jest.fn();
    const readiness = { register: jest.fn(() => unregister) } as unknown as ReadinessRegistry;
    const redis = {
      on: jest.fn(),
      ping: jest.fn().mockResolvedValue('PONG'),
      quit: jest.fn().mockResolvedValue('OK'),
    } as unknown as RedisClient;
    const contributor = new RedisLifecycle(redis, readiness);

    contributor.onModuleInit();
    expect(readiness.register).toHaveBeenCalledWith(contributor);
    await expect(contributor.check()).resolves.toEqual({ status: 'up' });

    contributor.onModuleDestroy();
    expect(unregister).toHaveBeenCalledTimes(1);

    await contributor.onApplicationShutdown();
    expect(redis.quit).toHaveBeenCalledTimes(1);
  });

  it('reports unexpected ping responses as down', async () => {
    const redis = {
      on: jest.fn(),
      ping: jest.fn().mockResolvedValue('LOADING'),
    } as unknown as RedisClient;
    const contributor = new RedisLifecycle(redis, {
      register: jest.fn(),
    } as unknown as ReadinessRegistry);

    await expect(contributor.check()).resolves.toEqual({ status: 'down' });
  });

  it('treats an intentionally disabled Redis dependency as ready', async () => {
    const readiness = { register: jest.fn() } as unknown as ReadinessRegistry;
    const contributor = new RedisLifecycle(null, readiness);

    contributor.onModuleInit();
    await expect(contributor.check()).resolves.toEqual({
      status: 'up',
      details: { enabled: false },
    });
    expect(readiness.register).not.toHaveBeenCalled();

    await contributor.onApplicationShutdown();
  });
});
