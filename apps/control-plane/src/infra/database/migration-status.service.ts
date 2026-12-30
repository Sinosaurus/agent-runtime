import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { DataSource } from 'typeorm';

export interface MigrationStatusSnapshot {
  initialized: boolean;
  hasPendingMigrations: boolean;
  appliedCount: number;
  appliedNames: string[];
}

/**
 * PostgreSQL Migration 状态与安全巡检服务：
 * - 生产环境遵循「发布 Job 单次执行 migration，应用 Pod 内 migrationsRun=false」约束；
 * - 启动期自动巡检是否存在未执行 migration 并打印明确告警，同时提供只读状态查询接口。
 */
@Injectable()
export class DatabaseMigrationStatusService implements OnModuleInit {
  private readonly logger: LoggerApi;

  constructor(
    private readonly dataSource: DataSource,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(DatabaseMigrationStatusService.name);
  }

  async onModuleInit(): Promise<void> {
    if (!this.dataSource.isInitialized) return;
    try {
      const hasPending = await this.dataSource.showMigrations();
      if (hasPending) {
        this.logger.warn(
          'pending PostgreSQL migrations detected; run migration Job before serving production traffic',
        );
      }
    } catch (error) {
      this.logger.debug('skipping startup migration check', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async getStatus(): Promise<MigrationStatusSnapshot> {
    if (!this.dataSource.isInitialized) {
      return {
        initialized: false,
        hasPendingMigrations: false,
        appliedCount: 0,
        appliedNames: [],
      };
    }

    const hasPendingMigrations = await this.dataSource.showMigrations();
    const rows = (await this.dataSource
      .query('SELECT "name" FROM "application_migrations" ORDER BY "timestamp" ASC')
      .catch(() => [])) as Array<{ name: string }>;

    return {
      initialized: true,
      hasPendingMigrations,
      appliedCount: rows.length,
      appliedNames: rows.map((r) => r.name),
    };
  }
}
