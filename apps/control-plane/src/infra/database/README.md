# PostgreSQL 适配器与生产规范

本目录是 REST 应用的 PostgreSQL 组合边界，包含连接池治理、超时保护、慢查询日志、事务重试与 `afterCommit` 钩子、readiness 探针、独立 migration DataSource 及版本化 migration。

## 行业生产标准（已内置到 `DatabaseModule` 与 `data-source.ts`）

1. **连接与超时三件套**（通过 Apollo `database` 配置）：
   - `statement_timeout`（默认 `15s`）：防止单条慢 SQL 拖垮连接池。
   - `idle_in_transaction_session_timeout`（默认 `30s`）：防止未提交长事务挂起，避免阻塞 `VACUUM` 引发死元组表膨胀。
   - `lock_timeout`（默认 `5s`）：锁冲突快速失败，避免 DDL/行锁排队导致全站雪崩。
   - `applicationName`：自动上报服务名，便于 DBA 在 `pg_stat_activity` 中秒级定位来源服务。
2. **慢查询结构化治理**：
   - `maxQueryExecutionTime`（默认 `500ms`）接入 `@nova-cbb/logger` 输出结构化告警，生产默认不打印全量 SQL 与敏感参数。
3. **短事务 + `afterCommit` 最终一致性（`DatabaseTransactionService`）**：
   - 事务内严禁调用外部 HTTP、LLM、OCR 或耗时 IO。
   - 遇到 PG 死锁（`40P01`）或序列化冲突（`40001`）自动指数退避重试。
   - 删 Redis 缓存、发 RocketMQ 消息统一注册到 `ctx.onAfterCommit(...)`，确保 DB 真正提交后才执行副作用。
4. **表结构与零停机 Migration 规范（Expand-Contract）**：
   - 所有时间列统一使用 `timestamptz`（UTC）；主键、外键、唯一约束、索引显式命名（`PK_` / `FK_` / `UQ_` / `IDX_` / `CHK_`）。
   - 大表加索引必须使用 `CREATE INDEX CONCURRENTLY`（需在 Migration 类设置 `transaction = false`），避免锁表写阻塞。
   - 改列名/删列必须分两期发布（先双写兼容 → 下个版本再清理旧列），禁止直接破坏性 DDL。
   - 生产由发布 Job 使用 `MIGRATION_DATABASE_URL` 单次执行 migration（`lock_timeout=5s`），应用 Pod 保持 `migrationsRun=false`、`synchronize=false`。

## 常用命令

```bash
MIGRATION_DATABASE_URL='postgresql://user:password@host:5432/database' pnpm migration:run
MIGRATION_DATABASE_URL='postgresql://user:password@host:5432/database' pnpm migration:show
MIGRATION_DATABASE_URL='postgresql://user:password@host:5432/database' pnpm migration:revert
pnpm --filter @nova-cbb/rest test -- database
```
