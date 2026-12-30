import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';

describe('Redis integration', () => {
  let redis: Redis;
  const key = `integration:${randomUUID()}`;

  beforeAll(async () => {
    redis = new Redis(requiredEnvironment('TEST_REDIS_URL'), {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    await redis.connect();
  });

  afterAll(async () => {
    if (!redis) return;
    await redis.del(key);
    await redis.quit();
  });

  it('verifies connectivity and an atomic idempotency-key workflow', async () => {
    await expect(redis.ping()).resolves.toBe('PONG');
    await expect(redis.set(key, 'accepted', 'EX', 30, 'NX')).resolves.toBe('OK');
    await expect(redis.set(key, 'duplicate', 'EX', 30, 'NX')).resolves.toBeNull();
    await expect(redis.get(key)).resolves.toBe('accepted');
    await expect(redis.ttl(key)).resolves.toBeGreaterThan(0);
  });
});

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`${name} is required for integration tests`);
  return value;
}
