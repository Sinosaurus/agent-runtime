import {
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { ReadinessRegistry, type ReadinessCheckResult } from '@nova-cbb/platform-http';
import { randomUUID } from 'node:crypto';
import { Producer, SimpleConsumer, type MessageView } from 'rocketmq-client-nodejs';
import { RedisCacheService } from '../redis/redis-cache.service';
import type {
  MqMessageEnvelope,
  MqPublishOptions,
  MqPublishReceipt,
  MqReceivedContext,
  MqSubscription,
} from './mq.types';

/** RocketMQ 行业规范建议单条消息不超过 64KB，大文件/解析块应存 MinIO 并在 MQ 中只传对象键 */
const BIG_MESSAGE_WARN_BYTES = 64 * 1024;
const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86_400;
const DEFAULT_MAX_DELIVERY_ATTEMPTS = 5;

/**
 * 行业标准 RocketMQ 5.x 通用收发服务（与 Java RocketMQ 5.x 客户端走同一套 gRPC Proxy 与 JSON 信封）：
 * - Producer：支持普通/延迟/顺序消息，内置 64KB BigMessage 告警与 traceId/eventType 透传；
 * - SimpleConsumer：默认开启基于 Redis 的 messageId 幂等去重（应对 At-Least-Once 重复投递），
 *   成功自动 ack，失败不 ack 触发重试，达到 maxDeliveryAttempts 触发死信告警回调；
 * - 生命周期：OnModuleInit → OnApplicationBootstrap → OnApplicationShutdown 优雅停机；
 * - 当 mq.enabled=false 时透明降级，不阻塞本地开发。
 */
@Injectable()
export class RocketMqService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown
{
  private readonly logger: LoggerApi;
  private readonly subscriptions: MqSubscription[] = [];
  private producer: Producer | null = null;
  private consumer: SimpleConsumer | null = null;
  private unregisterReadiness?: () => void;
  private pollingActive = false;
  private pollingPromise: Promise<void> | null = null;
  readonly name = 'rocketmq';

  constructor(
    private readonly appConfig: AppConfigService,
    private readonly readiness: ReadinessRegistry,
    logger: AppLogger,
    @Optional() private readonly cache?: RedisCacheService,
  ) {
    this.logger = logger.forContext(RocketMqService.name);
  }

  /** 业务模块在 onModuleInit 阶段注册订阅处理器，服务启动后统一开启消费循环。 */
  subscribe<T = unknown>(subscription: MqSubscription<T>): void {
    if (this.consumer) {
      throw new Error(
        `Cannot subscribe to "${subscription.topic}" after RocketMQ SimpleConsumer has started; register subscriptions in onModuleInit()`,
      );
    }
    this.subscriptions.push(subscription as MqSubscription);
  }

  async onModuleInit(): Promise<void> {
    const mq = this.appConfig.current.mq;
    if (!mq.enabled) {
      this.logger.info('RocketMQ is disabled (mq.enabled=false); running in no-op mode');
      return;
    }

    this.unregisterReadiness = this.readiness.register(this);

    const sessionCredentials =
      mq.accessKey.trim() && mq.secretKey.trim()
        ? { accessKey: mq.accessKey.trim(), accessSecret: mq.secretKey.trim() }
        : undefined;

    this.producer = new Producer({
      endpoints: mq.endpoints,
      namespace: mq.namespace,
      requestTimeout: mq.requestTimeoutMs,
      ...(sessionCredentials ? { sessionCredentials } : {}),
    });

    await this.producer.startup();
    this.logger.info('RocketMQ producer started', {
      endpoints: mq.endpoints,
      namespace: mq.namespace || '(default)',
      defaultTopic: mq.defaultTopic,
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    const mq = this.appConfig.current.mq;
    if (!mq.enabled || this.subscriptions.length === 0) return;

    const sessionCredentials =
      mq.accessKey.trim() && mq.secretKey.trim()
        ? { accessKey: mq.accessKey.trim(), accessSecret: mq.secretKey.trim() }
        : undefined;

    const topicTags = new Map<string, string>();
    for (const sub of this.subscriptions) {
      const existing = topicTags.get(sub.topic);
      const nextTag = sub.tag?.trim() || '*';
      if (!existing) {
        topicTags.set(sub.topic, nextTag);
      } else if (existing === '*' || nextTag === '*') {
        topicTags.set(sub.topic, '*');
      } else if (!existing.split('||').includes(nextTag)) {
        topicTags.set(sub.topic, `${existing}||${nextTag}`);
      }
    }

    this.consumer = new SimpleConsumer({
      endpoints: mq.endpoints,
      namespace: mq.namespace,
      consumerGroup: mq.consumerGroup,
      subscriptions: topicTags,
      awaitDuration: mq.awaitDurationMs,
      requestTimeout: mq.requestTimeoutMs,
      ...(sessionCredentials ? { sessionCredentials } : {}),
    });

    await this.consumer.startup();
    this.pollingActive = true;
    this.pollingPromise = this.runConsumeLoop();

    this.logger.info('RocketMQ simple consumer started', {
      consumerGroup: mq.consumerGroup,
      topics: Array.from(topicTags.entries()),
    });
  }

  async check(): Promise<ReadinessCheckResult> {
    if (!this.appConfig.current.mq.enabled) {
      return { status: 'up', details: { enabled: false } };
    }
    const producerReady = Boolean(this.producer?.isRunning());
    const consumerReady = this.subscriptions.length === 0 || Boolean(this.consumer?.isRunning());
    return producerReady && consumerReady
      ? { status: 'up' }
      : { status: 'down', details: { producerReady, consumerReady } };
  }

  /**
   * 发送统一 JSON 信封消息（支持普通、延迟、顺序消息），Java 侧可直接按相同字段反序列化。
   */
  async publish<T>(
    eventType: string,
    payload: T,
    options: MqPublishOptions = {},
  ): Promise<MqPublishReceipt> {
    const mq = this.appConfig.current.mq;
    const topic = options.topic?.trim() || mq.defaultTopic;
    const messageId = randomUUID();

    const envelope: MqMessageEnvelope<T> = {
      messageId,
      eventType,
      sourceService: this.appConfig.current.app.name,
      traceId: options.traceId,
      timestamp: new Date().toISOString(),
      schemaVersion: options.schemaVersion ?? '1.0',
      payload,
    };

    const body = Buffer.from(JSON.stringify(envelope), 'utf8');
    if (body.byteLength > BIG_MESSAGE_WARN_BYTES) {
      this.logger.warn(
        'large RocketMQ message payload detected (BigMessage risk); pass MinIO objectKey instead of raw blob',
        {
          topic,
          eventType,
          messageId,
          byteLength: body.byteLength,
          thresholdBytes: BIG_MESSAGE_WARN_BYTES,
        },
      );
    }

    if (!mq.enabled || !this.producer) {
      this.logger.debug('RocketMQ disabled; skipped publish', {
        topic,
        tag: options.tag,
        eventType,
        messageId,
      });
      return { sent: false, messageId, topic, tag: options.tag };
    }

    const properties = new Map<string, string>(Object.entries(options.properties ?? {}));
    properties.set('eventType', eventType);
    properties.set('sourceService', envelope.sourceService);
    properties.set('schemaVersion', envelope.schemaVersion);
    if (options.traceId) properties.set('traceId', options.traceId);

    const keys = Array.from(new Set([messageId, ...(options.keys ?? [])]));
    const receipt = await this.producer.send({
      topic,
      tag: options.tag,
      keys,
      messageGroup: options.messageGroup,
      delay: options.delaySeconds ? options.delaySeconds * 1_000 : undefined,
      properties,
      body,
    });

    this.logger.info('RocketMQ message published', {
      topic,
      tag: options.tag,
      eventType,
      messageId,
      brokerMessageId: receipt.messageId,
    });

    return {
      sent: true,
      messageId,
      brokerMessageId: receipt.messageId,
      topic,
      tag: options.tag,
    };
  }

  /**
   * 单条消息分发：
   * - 默认按 envelope.messageId 做基于 Redis 的幂等去重；
   * - 全部处理器成功后自动 ack；
   * - 解析异常（毒丸消息）或处理器失败不 ack 触发服务端重试，仅对实际失败的订阅在达到 maxDeliveryAttempts 时触发死信回调。
   */
  async dispatchMessage(
    message: MessageView,
    ackFn: (msg: MessageView) => Promise<void>,
  ): Promise<void> {
    const matching = this.subscriptions.filter(
      (sub) =>
        sub.topic === message.topic && (!sub.tag || sub.tag === '*' || sub.tag === message.tag),
    );

    if (matching.length === 0) {
      await ackFn(message);
      return;
    }

    const propsObj: Record<string, string> = {};
    if (message.properties) {
      for (const [k, v] of message.properties.entries()) {
        propsObj[k] = v;
      }
    }

    const context: MqReceivedContext = {
      brokerMessageId: message.messageId,
      topic: message.topic,
      tag: message.tag,
      keys: message.keys ?? [],
      deliveryAttempt: message.deliveryAttempt ?? 1,
      properties: propsObj,
    };

    let envelope: MqMessageEnvelope;
    try {
      envelope = this.parseEnvelope(message);
    } catch (parseError) {
      this.logger.error(parseError, 'RocketMQ message body parse failed (poison-pill)', {
        topic: message.topic,
        tag: message.tag,
        brokerMessageId: message.messageId,
        deliveryAttempt: context.deliveryAttempt,
      });
      const fallbackEnvelope: MqMessageEnvelope = {
        messageId: message.messageId,
        eventType: message.tag ?? 'raw.malformed',
        sourceService: propsObj.sourceService ?? 'external',
        traceId: propsObj.traceId,
        timestamp: new Date().toISOString(),
        schemaVersion: '1.0',
        payload: message.body.toString('utf8'),
      };
      await this.notifyDeadLetterIfReached(matching, fallbackEnvelope, context, parseError);
      return;
    }

    const outcomes = await Promise.allSettled(
      matching.map((sub) => this.executeSubscription(sub, envelope, context)),
    );

    const failedEntries = outcomes
      .map((outcome, index) => ({ outcome, sub: matching[index]! }))
      .filter(
        (entry): entry is { outcome: PromiseRejectedResult; sub: MqSubscription } =>
          entry.outcome.status === 'rejected',
      );

    if (failedEntries.length === 0) {
      await ackFn(message);
      return;
    }

    for (const { outcome, sub } of failedEntries) {
      this.logger.error(
        outcome.reason,
        'RocketMQ message handler failed; leaving unacked for retry',
        {
          topic: message.topic,
          tag: sub.tag ?? message.tag,
          messageId: envelope.messageId,
          brokerMessageId: message.messageId,
          deliveryAttempt: context.deliveryAttempt,
        },
      );
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential DLQ notifications for failed subscriptions.
      await this.notifyDeadLetterIfReached([sub], envelope, context, outcome.reason);
    }
  }

  private async notifyDeadLetterIfReached(
    subs: readonly MqSubscription[],
    envelope: MqMessageEnvelope,
    context: MqReceivedContext,
    error: unknown,
  ): Promise<void> {
    for (const sub of subs) {
      const maxAttempts = sub.maxDeliveryAttempts ?? DEFAULT_MAX_DELIVERY_ATTEMPTS;
      if (context.deliveryAttempt >= maxAttempts) {
        this.logger.error(error, 'RocketMQ message reached max delivery attempts (DLQ threshold)', {
          topic: context.topic,
          tag: sub.tag,
          messageId: envelope.messageId,
          deliveryAttempt: context.deliveryAttempt,
          maxAttempts,
        });
        if (sub.onDeadLetter) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- sequential DLQ callbacks per subscription.
          await Promise.resolve(sub.onDeadLetter(envelope, context, error)).catch(() => undefined);
        }
      }
    }
  }

  private async executeSubscription(
    sub: MqSubscription,
    envelope: MqMessageEnvelope,
    context: MqReceivedContext,
  ): Promise<void> {
    const useIdempotency = sub.idempotent !== false && Boolean(this.cache);
    if (!useIdempotency || !this.cache) {
      await sub.handler(envelope, context);
      return;
    }

    const idemKey = `${sub.topic}:${sub.tag ?? '*'}:${envelope.messageId}`;
    const alreadyDone = await this.cache.get<boolean>(idemKey, 'mq-idem');
    if (alreadyDone.hit && alreadyDone.value === true) {
      this.logger.info('skipping duplicate RocketMQ message (idempotency hit)', {
        topic: sub.topic,
        messageId: envelope.messageId,
      });
      return;
    }

    const lockResult = await this.cache.withDistributedLock(
      `mq:${idemKey}`,
      this.appConfig.current.mq.invisibleDurationMs,
      async () => {
        const recheck = await this.cache!.get<boolean>(idemKey, 'mq-idem');
        if (recheck.hit && recheck.value === true) return;
        await sub.handler(envelope, context);
        await this.cache!.set(idemKey, true, {
          namespace: 'mq-idem',
          ttlSeconds: sub.idempotencyTtlSeconds ?? DEFAULT_IDEMPOTENCY_TTL_SECONDS,
          jitterRatio: 0,
        });
      },
    );

    if (!lockResult.acquired) {
      throw new Error(
        `RocketMQ message ${envelope.messageId} is already being processed concurrently`,
      );
    }
  }

  private parseEnvelope(message: MessageView): MqMessageEnvelope {
    const rawText = message.body.toString('utf8');
    const parsed = JSON.parse(rawText) as Partial<MqMessageEnvelope>;

    if (
      parsed &&
      typeof parsed === 'object' &&
      'payload' in parsed &&
      typeof parsed.eventType === 'string'
    ) {
      return {
        messageId: parsed.messageId ?? message.messageId,
        eventType: parsed.eventType,
        sourceService: parsed.sourceService ?? 'unknown',
        traceId: parsed.traceId,
        timestamp: parsed.timestamp ?? new Date().toISOString(),
        schemaVersion: parsed.schemaVersion ?? '1.0',
        payload: parsed.payload,
      };
    }

    return {
      messageId: message.messageId,
      eventType: message.tag ?? 'raw.message',
      sourceService: message.properties?.get('sourceService') ?? 'external',
      traceId: message.properties?.get('traceId'),
      timestamp: new Date().toISOString(),
      schemaVersion: '1.0',
      payload: parsed,
    };
  }

  private async runConsumeLoop(): Promise<void> {
    const mq = this.appConfig.current.mq;
    while (this.pollingActive && this.consumer) {
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- intentional long-polling receive loop.
        const messages = await this.consumer.receive(mq.maxMessageNum, mq.invisibleDurationMs);
        if (messages.length > 0) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- process batch before pulling next batch for backpressure.
          await Promise.all(
            messages.map((msg) => this.dispatchMessage(msg, (m) => this.consumer!.ack(m))),
          );
        }
      } catch (error) {
        if (!this.pollingActive) break;
        this.logger.warn('RocketMQ receive poll failed; backing off before retry', {
          error: error instanceof Error ? error.message : String(error),
        });
        // oxlint-disable-next-line eslint/no-await-in-loop -- backoff delay on poll error.
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
  }

  onModuleDestroy(): void {
    this.pollingActive = false;
    this.unregisterReadiness?.();
  }

  async onApplicationShutdown(): Promise<void> {
    this.pollingActive = false;
    if (this.consumer) {
      await this.consumer.shutdown().catch((error: unknown) => {
        this.logger.warn('RocketMQ consumer shutdown error', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
      this.consumer = null;
    }
    if (this.pollingPromise) {
      await this.pollingPromise.catch(() => undefined);
      this.pollingPromise = null;
    }
    if (this.producer) {
      await this.producer.shutdown().catch((error: unknown) => {
        this.logger.warn('RocketMQ producer shutdown error', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
      this.producer = null;
    }
  }
}
