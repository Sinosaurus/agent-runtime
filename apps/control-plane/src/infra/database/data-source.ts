// oxlint-disable-next-line import/no-unassigned-import -- TypeORM CLI needs decorator metadata.
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { DocumentExtractionResultEntity } from '../../modules/agent/persistence/document-extraction-result.entity';
import { DocumentParseBlockEntity } from '../../modules/agent/persistence/document-parse-block.entity';
import { DocumentParseRunEntity } from '../../modules/agent/persistence/document-parse-run.entity';

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`${name} is required for database migrations`);
  return value;
}

function migrationSsl(): false | { rejectUnauthorized: boolean } {
  const enabled = process.env.MIGRATION_DATABASE_SSL?.trim().toLowerCase();
  if (!enabled || enabled === 'false') return false;
  if (enabled !== 'true') throw new Error('MIGRATION_DATABASE_SSL must be true or false');

  return {
    rejectUnauthorized: process.env.MIGRATION_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
  };
}

/**
 * 独立的 migration DataSource。
 *
 * 它刻意使用发布阶段 Secret，而不启动 Nest 或 Apollo，使 migration 能在应用 Pod
 * 滚动发布前只执行一次。
 */
export default new DataSource({
  type: 'postgres',
  url: requiredEnvironment('MIGRATION_DATABASE_URL'),
  ssl: migrationSsl(),
  applicationName: 'nova-business-migration-job',
  extra: {
    // 线上 DDL 拿不到锁时 5s 快速失败，防止锁队列雪崩阻塞业务读写
    lock_timeout: 5_000,
    statement_timeout: 120_000,
  },
  entities: [DocumentParseRunEntity, DocumentParseBlockEntity, DocumentExtractionResultEntity],
  migrations: [`${__dirname}/migrations/*{.ts,.js}`],
  migrationsTableName: 'application_migrations',
  synchronize: false,
});
