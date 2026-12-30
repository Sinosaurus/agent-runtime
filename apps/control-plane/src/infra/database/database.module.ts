import { Injectable, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import {
  HealthModule,
  ReadinessRegistry,
  type ReadinessCheckResult,
} from '@nova-cbb/platform-http';
import { DataSource, type Logger as TypeOrmLogger } from 'typeorm';
import { DocumentParsePersistence1790000000000 } from './migrations/1790000000000-DocumentParsePersistence';
import { DatabaseMigrationStatusService } from './migration-status.service';
import { DatabaseTransactionService } from './transaction.service';

/**
 * 桥接 TypeORM 慢查询与错误日志到统一结构化 Pino 日志，
 * 生产环境仅记录慢 SQL 与异常，不打印全量 SQL 与敏感参数。
 */
class StructuredTypeOrmLogger implements TypeOrmLogger {
  private readonly logger: LoggerApi;

  constructor(appLogger: AppLogger) {
    this.logger = appLogger.forContext('PostgreSQL');
  }

  logQuery(): void {
    // 生产默认不打印全量 SQL，避免日志风暴与敏感参数泄露
  }

  logQueryError(error: string | Error, query: string): void {
    this.logger.error(error, 'PostgreSQL query error', { query: query.slice(0, 500) });
  }

  logQuerySlow(time: number, query: string): void {
    this.logger.warn('slow PostgreSQL query detected', {
      durationMs: time,
      query: query.slice(0, 500),
    });
  }

  logSchemaBuild(message: string): void {
    this.logger.debug(message);
  }

  logMigration(message: string): void {
    this.logger.info(message);
  }

  log(level: 'log' | 'info' | 'warn', message: unknown): void {
    if (level === 'warn') {
      this.logger.warn(String(message));
    } else {
      this.logger.info(String(message));
    }
  }
}

@Injectable()
export class DatabaseReadinessContributor implements OnModuleInit, OnModuleDestroy {
  private unregister?: () => void;
  readonly name = 'postgres';

  constructor(
    private readonly dataSource: DataSource,
    private readonly readiness: ReadinessRegistry,
  ) {}

  onModuleInit(): void {
    this.unregister = this.readiness.register(this);
  }

  async check(): Promise<ReadinessCheckResult> {
    if (!this.dataSource.isInitialized) return { status: 'down' };
    await this.dataSource.query('SELECT 1');
    return { status: 'up' };
  }

  onModuleDestroy(): void {
    this.unregister?.();
  }
}

@Module({
  imports: [
    HealthModule,
    TypeOrmModule.forRootAsync({
      inject: [AppConfigService, AppLogger],
      useFactory: (appConfig: AppConfigService, appLogger: AppLogger) => {
        const db = appConfig.current.database;
        if (!db.enabled) {
          throw new Error('The REST application requires database.enabled=true');
        }

        return {
          type: 'postgres' as const,
          url: db.url,
          ssl: db.ssl ? { rejectUnauthorized: true } : false,
          applicationName: appConfig.current.app.name,
          extra: {
            max: db.poolMax,
            connectionTimeoutMillis: 3_000,
            idleTimeoutMillis: 30_000,
            // PG 生产超时三件套：防慢 SQL、防挂起事务阻塞 VACUUM、防等锁雪崩
            statement_timeout: db.statementTimeoutMs,
            idle_in_transaction_session_timeout: db.idleInTransactionTimeoutMs,
            lock_timeout: db.lockTimeoutMs,
          },
          maxQueryExecutionTime: db.slowQueryMs,
          logger: new StructuredTypeOrmLogger(appLogger),
          autoLoadEntities: true,
          migrations: [DocumentParsePersistence1790000000000],
          migrationsTableName: 'application_migrations',
          // 全环境统一由 migration 驱动 Schema，禁止静默同步导致环境漂移
          synchronize: false,
          // 生产 migration 由发布 Job 单次执行，绝不能让每个 Pod 并发改 schema。
          migrationsRun: false,
          retryAttempts: 5,
          retryDelay: 3_000,
        };
      },
    }),
  ],
  providers: [
    DatabaseReadinessContributor,
    DatabaseMigrationStatusService,
    DatabaseTransactionService,
  ],
  exports: [DatabaseMigrationStatusService, DatabaseTransactionService],
})
/** REST PostgreSQL 组合模块；database 必须在应用发布前由 DBA/IaC 创建。 */
export class DatabaseModule {}
