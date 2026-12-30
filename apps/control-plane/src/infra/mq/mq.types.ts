/**
 * 与 Java RocketMQ 5.x 微服务通用的跨语言 JSON 消息信封。
 * Java 侧使用 Jackson 序列化/反序列化同一字段即可无痛互通。
 */
export interface MqMessageEnvelope<T = unknown> {
  /** 全局幂等键（UUID），消费者侧应以此做幂等去重 */
  messageId: string;
  /** 业务事件类型（如 "document.parse.completed"） */
  eventType: string;
  /** 生产方服务名（对应 Apollo app.name） */
  sourceService: string;
  /** 分布式链路追踪 ID（透传 X-Request-Id / OTel traceId） */
  traceId?: string;
  /** ISO-8601 UTC 时间戳 */
  timestamp: string;
  /** 消息契约版本号 */
  schemaVersion: string;
  /** 业务载荷 */
  payload: T;
}

export interface MqPublishOptions {
  /** 目标 Topic，省略时使用 Apollo mq.defaultTopic */
  topic?: string;
  /** 消息过滤 Tag（对应 RocketMQ Tag） */
  tag?: string;
  /** RocketMQ 索引 Key 列表，便于控制台按业务单号/documentId 检索 */
  keys?: string[];
  /** 顺序消息分组（FIFO MessageGroup） */
  messageGroup?: string;
  /** 延迟投递秒数（RocketMQ 5.x 定时/延迟消息） */
  delaySeconds?: number;
  /** 链路追踪 ID */
  traceId?: string;
  /** 附加给 RocketMQ User Properties 的自定义键值（与 Java Message.getProperties() 互通） */
  properties?: Record<string, string>;
  /** 契约版本，默认 "1.0" */
  schemaVersion?: string;
}

export interface MqPublishReceipt {
  sent: boolean;
  messageId: string;
  brokerMessageId?: string;
  topic: string;
  tag?: string;
}

export interface MqReceivedContext {
  brokerMessageId: string;
  topic: string;
  tag?: string;
  keys: string[];
  deliveryAttempt: number;
  properties: Record<string, string>;
}

export type MqMessageHandler<T = unknown> = (
  envelope: MqMessageEnvelope<T>,
  context: MqReceivedContext,
) => Promise<void>;

export interface MqSubscription<T = unknown> {
  topic: string;
  /** Tag 过滤表达式（默认 "*" 表示订阅该 Topic 全部 Tag） */
  tag?: string;
  /** 是否开启基于 Redis 的自动幂等去重（默认 true，按 envelope.messageId 防重复消费） */
  idempotent?: boolean;
  /** 幂等记录保留时长（秒），默认 24 小时 */
  idempotencyTtlSeconds?: number;
  /** 触发死信告警回调的投递次数阈值（默认 5 次） */
  maxDeliveryAttempts?: number;
  /** 达到最大重试次数时的死信告警/落库回调 */
  onDeadLetter?: (
    envelope: MqMessageEnvelope<T>,
    context: MqReceivedContext,
    error: unknown,
  ) => Promise<void> | void;
  handler: MqMessageHandler<T>;
}
