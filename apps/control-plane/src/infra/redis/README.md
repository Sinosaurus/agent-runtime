# Redis 适配器与缓存规范

Redis 默认采用 `ioredis` Cluster，节点来自 Apollo YAML 的 `redis.nodes`；也保留 `single` 模式用于本地兼容。

## 导出能力

- `REDIS` token（`RedisClient | null`）：底层 `ioredis` 客户端，禁用时为 `null`。
- `RedisCacheService`：遵循企业级 Redis 规范的通用缓存与分布式锁服务：
  - **Cache-Aside + Singleflight**：`getOrSet(key, loader, options)` 合并单 Pod 热点并发回源，防止缓存击穿。
  - **防缓存穿透**：默认对 `null / undefined` 写入短 TTL 哨兵值（`nullTtlSeconds: 30`）。
  - **防缓存雪崩**：默认对 TTL 施加 `±10%` 随机抖动（`jitterRatio`）。
  - **BigKey 告警**：单值超过 `64 KB` 自动打印 `warn` 日志；解析块等大对象必须存 MinIO / PostgreSQL。
  - **非阻塞销毁**：`del()` / `invalidateTag()` 优先使用 `UNLINK` 后台回收内存，禁止 `KEYS *` / `FLUSHDB`。
  - **O(1) 全量失效**：配合 `useNamespaceVersion: true` 与 `bumpNamespaceVersion(namespace)` 实现无删除扫描的整模块缓存失效。
  - **分布式互斥锁**：`withDistributedLock(lockName, ttlMs, task)` 使用 `SET NX PX` + Lua 原子校验释放，适用于多 Pod 防重与 RocketMQ 消费幂等。
  - **生命周期**：`OnApplicationBootstrap` 执行已注册的预热任务；`OnModuleDestroy` 清理 `inflight`；`RedisLifecycle.onApplicationShutdown` 执行 `quit()` 有序排空命令再断连。

## 验证命令

```bash
pnpm --filter @nova-cbb/rest test -- redis
```
