# `@nova-cbb/contracts`

跨服务及前后端/Java 互通共享的运行时 Zod 契约包，保持零 NestJS/ORM 框架依赖（供 `scripts/check-architecture.mjs` 约束）。

## 包含契约

- `DocumentFormatSchema` / `ParserTypeSchema` / `LlmProviderSchema` / `IocTypeSchema`：文档解析智能体枚举契约。
- `MqMessageEnvelopeSchema`：与 Java RocketMQ 5.x 服务互通的统一 JSON 消息信封契约。

```bash
pnpm --filter @nova-cbb/contracts build
pnpm --filter @nova-cbb/contracts test
```
