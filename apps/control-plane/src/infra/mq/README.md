# RocketMQ 5.x 适配器与行业规范（与 Java 互通）

本目录封装官方 Apache RocketMQ 5.x Node.js gRPC 客户端（`rocketmq-client-nodejs`），与 Java RocketMQ 5.x 客户端共用同一套 gRPC Proxy（默认端口 `8081`）、Topic、Tag、延迟消息、顺序消息及 JSON 信封格式。

## 行业生产标准（已内置到 `RocketMqService`）

1. **Topic / Group / Tag 命名规范**：
   - Topic：`{业务域}_{事件类型}_topic`（或统一事件总线 `nova-business-events` + 细粒度 `Tag` 区分事件，同一业务域尽量复用 Topic 避免 Topic 爆炸）。
   - ConsumerGroup：`GID_{服务名}_{业务场景}`，**严禁两个不同订阅关系的业务共用同一个 ConsumerGroup**（否则会导致消费路由紊乱和漏消费）。
   - 索引 Key：发送时把业务主键（如 `documentId`、`parseRunId`）放入 `keys[]`，便于 RocketMQ 控制台秒级查轨迹。
2. **At-Least-Once 与消费端幂等（强制）**：
   - RocketMQ 保证至少投递一次，不保证只投递一次；`RocketMqService` 默认开启基于 `RedisCacheService` 的 `messageId` 分布式锁 + 24h 去重标记（`idempotent: true`）。
   - 涉及资金/核心状态变更的业务，仍应在 DB 层配合唯一约束做最终幂等兜底。
3. **消息体瘦身（64KB 红线）**：
   - 严禁把 PDF 二进制或几 MB 的解析块直接塞进 MQ Body；超过 `64 KB` 会触发 `BigMessage` 告警。正确做法是文件存 MinIO、结果存 PG，MQ 只传 `{ documentId, parseRunId, minioObjectKey }`。
4. **事务与发消息一致性**：
   - 配合 `DatabaseTransactionService.runInTransaction()` 的 `ctx.onAfterCommit(() => mq.publish(...))` 确保 DB 事务提交后再发消息；强一致金融/订单场景可再配合本地消息表（Transactional Outbox）或 RocketMQ 事务消息。
5. **重试与死信队列（DLQ）治理**：
   - 消费抛错时不调用 `ack`，由 RocketMQ 服务端按退避策略重投；达到 `maxDeliveryAttempts`（默认 5 次）自动触发结构化错误日志及 `onDeadLetter` 回调，便于接入告警与人工补偿。

## 跨语言 JSON 信封约定（NestJS ↔ Java）

```json
{
  "messageId": "550e8400-e29b-41d4-a716-446655440000",
  "eventType": "document.parse.completed",
  "sourceService": "nova-business-rest",
  "traceId": "req-123456",
  "timestamp": "2026-12-01T00:00:00.000Z",
  "schemaVersion": "1.0",
  "payload": {
    "parseRunId": "...",
    "documentId": "..."
  }
}
```
