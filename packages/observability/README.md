# `@nova-cbb/observability`

离线友好的 OpenTelemetry 运行时，提供 HTTP、Express、Nest、PostgreSQL、ioredis、Pino 与 Node runtime 的精选插桩，并通过 OTLP 导出 traces 和 metrics。

## 启动方式

生产启动脚本必须在业务入口加载前 preload register：

```bash
node --require @nova-cbb/observability/register dist/main.js
```

这样 HTTP、数据库等模块在首次加载前已完成插桩。`OTEL_ENABLED=false` 时不创建 SDK，也不需要连接外部 Devtools；适合内网和本地离线开发。

常用引导参数包括 `OTEL_ENABLED`、`OTEL_SERVICE_NAME`、`OTEL_EXPORTER_OTLP_ENDPOINT`、`OTEL_TRACE_SAMPLE_RATIO` 与 `OTEL_EXPORT_INTERVAL_MS`，详见[可观测性指南](../../docs/guide/observability.md)。

## 约束

- 生产采样率和导出间隔必须结合流量、成本和故障定位需求设置。
- 进程收到 SIGTERM/SIGINT 时会 flush 并关闭 exporter；Kubernetes 终止宽限期需覆盖这段时间。
- 业务代码不应直接依赖具体 exporter，手工埋点只依赖 OpenTelemetry API。

```bash
pnpm --filter @nova-cbb/observability test
```
