# MinIO 适配器

本目录根据 Apollo `minio` section 创建对象存储客户端，并将目标 bucket 是否存在注册到 readiness。

模块导出 `MINIO` token，类型为 `Client | null`。配置禁用时 readiness 返回 up 并标记 `enabled=false`；启用但 bucket 不存在时返回 down。bucket 应由 IaC/发布初始化流程创建，应用启动阶段不隐式创建生产资源。

访问密钥、Secret 和 endpoint 变更后需要滚动重启，当前模块不会热替换已创建客户端。生产必须使用独立最小权限账号，限制到所需 bucket/action，并配套 TLS、对象生命周期、容量、备份与审计策略。

```bash
pnpm --filter @nova-cbb/rest test -- minio-readiness.spec.ts
```

完整 Apollo 示例见[配置指南](../../../../../docs/configuration.md)。
