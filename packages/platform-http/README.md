# `@nova-cbb/platform-http`

Nest HTTP 平台层，集中提供应用引导、安全基线、身份解析、审计、统一响应/异常、请求日志上下文、限流和健康检查。

## 主要能力

- `configureHttpApplication`：统一 Helmet、CORS、1 MiB JSON 限制、全局前缀、DTO 严格校验、Swagger 和 shutdown hooks。
- `HttpPlatformModule`：装配全局 Guard、Interceptor、Filter 与平台服务。
- `IdentityResolver`：优先使用网关身份 Header；全部缺失时使用 Bearer Token 调用 Sirius。
- `ReadinessRegistry`：由 Apollo、PG、Redis、MinIO 等 contributor 注册就绪状态。
- `ApiResponseInterceptor` / `HttpExceptionFilter`：统一成功与错误输出，同时隐藏下游内部细节。

## 应用接入

```ts
@Module({ imports: [HttpPlatformModule] })
export class AppModule {}

const result = await configureHttpApplication(app, {
  title: 'Example API',
  description: 'Example service',
});
if (result.listen) await app.listen(result.port, '0.0.0.0');
```

Controller 通过 `@CurrentUser()` 获取身份。业务模块不直接解析网关 Header，不自行验证 Token，也不要重复注册全局 Filter/Guard。公开端点必须显式使用 `@Public()`；默认接口需要身份但框架不刻意扩展业务权限模型。

平台包只放跨应用稳定的 HTTP 横切能力，不应继续吸收具体领域规则或 REST/Web 专属客户端。新增全局行为必须有组件测试，验证成功、异常、身份缺失、重复 Header 和敏感信息边界。

```bash
pnpm --filter @nova-cbb/platform-http test
```

更多说明见[共享平台能力](../../docs/guide/common-module.md)与[健康检查](../../docs/guide/health-module.md)。
