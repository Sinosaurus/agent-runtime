# `@nova-cbb/config`

统一的 Apollo 配置包，负责启动参数解析、YAML/properties/JSON namespace 拉取、顺序覆盖、格式归一化、schema 校验、热刷新与本地最后有效快照缓存。

## 配置生命周期

```text
进程环境中的 Apollo 引导参数
  -> 按 APOLLO_NAMESPACES 拉取文档
  -> 依声明顺序深度合并（后者覆盖前者）
  -> common_ 前缀归一化
  -> Zod 严格校验与生产安全校验
  -> 原子发布只读配置快照
  -> 成功后写入带校验和的本地缓存
```

远端刷新校验失败时保留上一份有效配置，不向消费者暴露半成品。缓存会校验 AppId、cluster、地址、namespace 顺序、schema 版本、有效期和 checksum。

## 使用

```ts
import { AppConfigService, ApplicationConfigModule } from '@nova-cbb/config';

@Module({ imports: [ApplicationConfigModule] })
export class AppModule {}

const config = appConfig.current.database;
const unsubscribe = appConfig.onChange((next) => {
  // 仅对明确支持热更新的消费者重建资源。
});
```

`ApplicationConfigModule` 是全局模块。`current` 是深冻结快照，业务代码不得修改它。Apollo 引导参数来自进程环境/Kubernetes ConfigMap 或 Secret；应用的 PG、Redis、HTTP 等配置来自 Apollo，不加载 `.env`。

## 兼容与覆盖

- `common_pg` 映射为 `database`，`common_redis` 映射为 `redis`。
- 任意连续前缀均可兼容，例如 `common_common_pg`。
- 同一文档内 canonical section 优先于 `common_*`；跨 namespace 仍严格遵循声明顺序。
- 所有顶层和 section 均为 strict，未知配置键会使候选快照失效。

新增或破坏性修改配置 schema 时必须同步更新 `APPLICATION_CONFIG_SCHEMA_VERSION`、Apollo 示例、单元测试和[配置指南](../../docs/configuration.md)。

## 验证

```bash
pnpm --filter @nova-cbb/config test
pnpm --filter @nova-cbb/config typecheck
```
