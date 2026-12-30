# `@nova-cbb/logger`

统一日志基础包，整合**应用结构化日志（Pino + MDC）**与**业务/审计/Agent 日志生成落盘导出**能力。

## 核心能力

### 1. 应用结构化日志（`StructuredLoggerModule` / `AppLogger`）

- 基于 `pino` + `nestjs-pino`，统一 JSON 信封（`service`、`environment`、`timestamp`、`requestId`、`durationMs`、`httpRequest`、`httpResponse`）。
- 基于 `AsyncLocalStorage` 的请求上下文 MDC（`LogContextService`），自动注入 `requestId` / `traceId` / `actorId`。
- 6 层嵌套敏感字段脱敏（`authorization`、`cookie`、`password`、`token`、`apiKey`、`secret` 等）。
- **错误完整堆栈打印（`serializeErrorWithStack`）**：自动序列化 `type`、`message`、`stack`、`code`、`statusCode` 及嵌套 `cause` 链（最多 4 层），非 `Error` 抛出值也会补全调用栈。
- **健康检查接口过滤（`isHealthCheckUrl`）**：默认过滤 `/health`、`/health/*`、`/healthz`、`/live`、`/livez`、`/ready`、`/readyz`、`/ping`、`/status`、`/metrics`、`/actuator/health` 等探针请求，避免刷屏。

### 2. 日志生成、滚动落盘与导出（`LogGeneratorModule` / `LogGeneratorService`）

- 支持 `business / audit / agent / http / system` 结构化日志生成，自动复用健康检查过滤与错误完整堆栈序列化。
- 按天命名（`<prefix>-YYYY-MM-DD.<jsonl|log>`）+ 按文件大小自动滚动切分（默认 20 MB）+ 过期文件清理（默认保留 14 天）。
- 支持导出为 `jsonl`、`log`（带多行缩进堆栈与 `Caused by:` 链）和 `csv`（RFC 4180 转义）。

## 使用示例

```ts
import {
  AppLogger,
  LogGeneratorModule,
  LogGeneratorService,
  StructuredLoggerModule,
} from '@nova-cbb/logger';

// 1. 注册结构化日志与日志生成模块
@Module({
  imports: [
    StructuredLoggerModule,
    LogGeneratorModule.forRoot({
      service: 'nova-business-service',
      outputDir: './logs/audit',
      fileFormat: 'jsonl', // 或 'log'
      maxFileSizeBytes: 20 * 1024 * 1024,
      maxRetentionDays: 14,
      filterHealthChecks: true,
    }),
  ],
})
export class AppModule {}

// 2. 生成并落盘业务/异常日志（健康检查路径自动跳过）
await logGenerator.emit({
  category: 'agent',
  event: 'document.parse.failed',
  message: 'PDF OCR fallback failed',
  httpMethod: 'POST',
  httpPath: '/api/agent/parse',
  error: new Error('OCR timeout', { cause: new Error('ECONNRESET') }),
});
```
