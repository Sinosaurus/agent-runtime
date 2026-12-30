import { parseApplicationConfig, type AppConfigService } from '@nova-cbb/config';
import type { AppLogger, LoggerApi } from '@nova-cbb/logger';
import type { ReadinessRegistry } from '@nova-cbb/platform-http';
import type { MessageView } from 'rocketmq-client-nodejs';
import { RedisCacheService } from '../../redis/redis-cache.service';
import type { RedisClient } from '../../redis/redis.module';
import { RocketMqService } from '../rocketmq.service';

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

function createMemoryCache(appConfig: AppConfigService, logger: AppLogger): RedisCacheService {
  const kv = new Map<string, string>();
  const client = {
    get: jest.fn(async (k: string) => kv.get(k) ?? null),
    set: jest.fn(async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes('NX') && kv.has(k)) return null;
      kv.set(k, v);
      return 'OK';
    }),
    eval: jest.fn(async (_s: string, _n: number, k: string, tok: string) => {
      if (kv.get(k) === tok) {
        kv.delete(k);
        return 1;
      }
      return 0;
    }),
  } as unknown as RedisClient;
  return new RedisCacheService(client, appConfig, logger);
}

describe('RocketMqService', () => {
  const readiness = { register: jest.fn(() => jest.fn()) } as unknown as ReadinessRegistry;

  it('degrades cleanly to no-op and warns on BigMessage (>64KB)', async () => {
    const config = {
      current: parseApplicationConfig({ mq: { enabled: false } }),
    } as AppConfigService;
    const { api, logger } = createMockLogger();
    const service = new RocketMqService(config, readiness, logger);

    await service.onModuleInit();
    const receipt = await service.publish(
      'document.parsed',
      { blob: 'a'.repeat(70 * 1024) },
      { tag: 'doc' },
    );
    expect(receipt.sent).toBe(false);
    expect(api.warn).toHaveBeenCalledWith(
      expect.stringContaining('BigMessage'),
      expect.objectContaining({ thresholdBytes: 64 * 1024 }),
    );
    expect(await service.check()).toEqual({ status: 'up', details: { enabled: false } });
  });

  it('deduplicates repeated deliveries automatically via Redis idempotency', async () => {
    const config = {
      current: parseApplicationConfig({ mq: { enabled: false } }),
    } as AppConfigService;
    const { logger } = createMockLogger();
    const cache = createMemoryCache(config, logger);
    const service = new RocketMqService(config, readiness, logger, cache);
    const handler = jest.fn().mockResolvedValue(undefined);

    service.subscribe({
      topic: 'nova-business-events',
      tag: 'doc.completed',
      handler,
    });

    const ack = jest.fn().mockResolvedValue(undefined);
    const fakeMessage = {
      messageId: 'broker-msg-1',
      topic: 'nova-business-events',
      tag: 'doc.completed',
      keys: ['doc-1'],
      deliveryAttempt: 1,
      properties: new Map([['traceId', 'trace-123']]),
      body: Buffer.from(
        JSON.stringify({
          messageId: 'uuid-dup-1',
          eventType: 'document.parse.completed',
          sourceService: 'java-workflow-service',
          timestamp: '2026-12-01T00:00:00.000Z',
          schemaVersion: '1.0',
          payload: { documentId: 'doc-1' },
        }),
        'utf8',
      ),
    } as unknown as MessageView;

    await service.dispatchMessage(fakeMessage, ack);
    await service.dispatchMessage(fakeMessage, ack);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(2);
  });

  it('invokes onDeadLetter callback and skips ack when handler fails at maxDeliveryAttempts', async () => {
    const config = {
      current: parseApplicationConfig({ mq: { enabled: false } }),
    } as AppConfigService;
    const { logger } = createMockLogger();
    const service = new RocketMqService(config, readiness, logger);
    const onDeadLetter = jest.fn();

    service.subscribe({
      topic: 'nova-business-events',
      tag: 'fail',
      maxDeliveryAttempts: 3,
      onDeadLetter,
      handler: async () => {
        throw new Error('downstream unavailable');
      },
    });

    const ack = jest.fn().mockResolvedValue(undefined);
    const fakeMessage = {
      messageId: 'broker-msg-2',
      topic: 'nova-business-events',
      tag: 'fail',
      keys: [],
      deliveryAttempt: 3,
      properties: new Map(),
      body: Buffer.from(JSON.stringify({ hello: 'java' }), 'utf8'),
    } as unknown as MessageView;

    await service.dispatchMessage(fakeMessage, ack);
    expect(ack).not.toHaveBeenCalled();
    expect(onDeadLetter).toHaveBeenCalledTimes(1);
  });

  it('handles malformed non-JSON poison-pill messages without crashing and notifies only failed subscriptions on partial failure', async () => {
    const config = {
      current: parseApplicationConfig({ mq: { enabled: false } }),
    } as AppConfigService;
    const { logger } = createMockLogger();
    const service = new RocketMqService(config, readiness, logger);
    const healthyDlq = jest.fn();
    const brokenDlq = jest.fn();

    service.subscribe({
      topic: 'nova-business-events',
      tag: 'multi',
      maxDeliveryAttempts: 2,
      onDeadLetter: healthyDlq,
      handler: async () => undefined,
    });
    service.subscribe({
      topic: 'nova-business-events',
      tag: 'multi',
      maxDeliveryAttempts: 2,
      onDeadLetter: brokenDlq,
      handler: async () => {
        throw new Error('broken subscriber');
      },
    });

    const ack = jest.fn().mockResolvedValue(undefined);
    await service.dispatchMessage(
      {
        messageId: 'poison-1',
        topic: 'nova-business-events',
        tag: 'multi',
        keys: [],
        deliveryAttempt: 2,
        properties: new Map(),
        body: Buffer.from('{not-json', 'utf8'),
      } as unknown as MessageView,
      ack,
    );
    expect(ack).not.toHaveBeenCalled();
    expect(healthyDlq).toHaveBeenCalledTimes(1);
    expect(brokenDlq).toHaveBeenCalledTimes(1);

    healthyDlq.mockClear();
    brokenDlq.mockClear();

    await service.dispatchMessage(
      {
        messageId: 'partial-1',
        topic: 'nova-business-events',
        tag: 'multi',
        keys: [],
        deliveryAttempt: 2,
        properties: new Map(),
        body: Buffer.from(JSON.stringify({ ok: true }), 'utf8'),
      } as unknown as MessageView,
      ack,
    );
    expect(ack).not.toHaveBeenCalled();
    // 只有真正失败的订阅者触发死信回调
    expect(healthyDlq).not.toHaveBeenCalled();
    expect(brokenDlq).toHaveBeenCalledTimes(1);
  });
});
