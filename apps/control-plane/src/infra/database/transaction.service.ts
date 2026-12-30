import { Injectable } from '@nestjs/common';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { DataSource, type EntityManager } from 'typeorm';

export type PgIsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface TransactionContext {
  manager: EntityManager;
  /**
   * 注册事务提交后回调（如删除 Redis 缓存、发送 RocketMQ 事件）：
   * 只有数据库事务真正 COMMIT 成功后才会触发，事务回滚时自动丢弃，避免脏消息/脏缓存。
   */
  onAfterCommit(hook: () => Promise<void> | void): void;
}

export interface RunInTransactionOptions {
  isolationLevel?: PgIsolationLevel;
  /** 遇到 PostgreSQL 死锁(40P01)或序列化冲突(40001)时的最大重试次数，默认 2 次 */
  maxRetries?: number;
}

const RETRYABLE_PG_CODES = new Set(['40001', '40P01']);

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as { code?: unknown; driverError?: { code?: unknown } };
  if (typeof candidate.code === 'string') return candidate.code;
  if (typeof candidate.driverError?.code === 'string') return candidate.driverError.code;
  return undefined;
}

/**
 * 行业标准 PostgreSQL 事务管理服务：
 * - 短事务封装，支持指定隔离级别；
 * - 遇到 PG 死锁（40P01）或序列化冲突（40001）自动指数退避重试；
 * - 提供 onAfterCommit 钩子，确保「先提交 DB 事务 → 再删缓存 / 发 MQ」的最终一致性。
 */
@Injectable()
export class DatabaseTransactionService {
  private readonly logger: LoggerApi;

  constructor(
    private readonly dataSource: DataSource,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(DatabaseTransactionService.name);
  }

  async runInTransaction<T>(
    work: (ctx: TransactionContext) => Promise<T>,
    options: RunInTransactionOptions = {},
  ): Promise<T> {
    const isolation = options.isolationLevel ?? 'READ COMMITTED';
    const maxRetries = Math.max(0, options.maxRetries ?? 2);

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const afterCommitHooks: Array<() => Promise<void> | void> = [];
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- intentional retry loop on 40001/40P01.
        const result = await this.dataSource.transaction(isolation, async (manager) =>
          work({
            manager,
            onAfterCommit: (hook) => {
              afterCommitHooks.push(hook);
            },
          }),
        );

        // 事务已成功提交，顺序执行提交后副作用（单个失败记录日志，不回滚已提交事务）
        for (const hook of afterCommitHooks) {
          try {
            // oxlint-disable-next-line eslint/no-await-in-loop -- preserve registration order of after-commit hooks.
            await hook();
          } catch (hookError) {
            this.logger.error(
              hookError,
              'after-commit hook failed after PostgreSQL transaction committed',
            );
          }
        }
        return result;
      } catch (error) {
        const pgCode = extractPgErrorCode(error);
        const canRetry = Boolean(pgCode && RETRYABLE_PG_CODES.has(pgCode) && attempt < maxRetries);
        if (!canRetry) throw error;

        const backoffMs = 50 * 2 ** attempt;
        this.logger.warn('retrying PostgreSQL transaction after transient conflict', {
          pgCode,
          attempt: attempt + 1,
          backoffMs,
        });
        // oxlint-disable-next-line eslint/no-await-in-loop -- exponential backoff before retry.
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }

    throw new Error('Unreachable transaction retry loop termination');
  }
}
