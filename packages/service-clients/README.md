# `@nova-cbb/service-clients`

面向内部微服务的 Feign 风格客户端基础设施。目前包含 Sirius Auth、Audit 与 Message 客户端，以及统一的 `ServiceHttpClient` 传输层。

## 统一行为

- 传播 `authorization`、`x-request-id`、`x-actor-id`、`traceparent` 与 `tracestate`。
- 对 timeout、network、HTTP、invalid-response、invalid-request 进行稳定分类。
- 使用 runtime validator 拒绝不符合契约的成功响应。
- 日志仅记录服务名、方法、path、耗时和安全状态，不记录 Token 与响应正文。
- 保护认证、追踪、幂等等 Header，调用方不能用自定义 Header 覆盖。

框架不自动重试。尤其 POST/写请求在没有幂等保证时重试会产生重复副作用；若未来增加重试，应按方法、错误类型、幂等键和总超时预算配置，并配套熔断/指标。

## 增加客户端

1. 为具体服务建立窄接口 client，集中配置 service 名、URL、path 和 timeout。
2. 在网络边界使用 Zod 或等价 validator 校验响应。
3. 通过 `ServiceClientsModule` 导出，禁止业务侧直接散落 `fetch`。
4. 覆盖成功、4xx、5xx、超时、网络失败、非法响应、Header 传播与不自动重试测试。

```bash
pnpm --filter @nova-cbb/service-clients test
```

调用示例见[服务通信演示](../../docs/service-communication-demo.md)。
