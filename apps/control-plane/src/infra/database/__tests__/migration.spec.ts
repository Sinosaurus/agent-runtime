import type { QueryRunner } from 'typeorm';
import { DocumentParsePersistence1790000000000 } from '../migrations/1790000000000-DocumentParsePersistence';

function createRecordingQueryRunner() {
  const queries: string[] = [];
  const runner = {
    query: jest.fn(async (sql: string) => {
      queries.push(sql.trim());
    }),
  } as unknown as QueryRunner;
  return { queries, runner };
}

describe('PostgreSQL migrations', () => {
  it('creates and cleanly reverts document parse persistence tables with FKs and indexes', async () => {
    const migration = new DocumentParsePersistence1790000000000();

    const up = createRecordingQueryRunner();
    await migration.up(up.runner);
    const upSql = up.queries.join('\n');

    expect(upSql).toContain('CREATE TABLE "document_parse_runs"');
    expect(upSql).toContain('CREATE TABLE "document_parse_blocks"');
    expect(upSql).toContain('CREATE TABLE "document_extraction_results"');
    expect(upSql).toContain('"char_rects" jsonb');
    expect(upSql).toContain('"raw_value" text');
    expect(upSql).toContain('"category" character varying(64)');
    expect(upSql).toContain('"context_note" text');
    expect(upSql).toContain('FK_document_parse_blocks_run');
    expect(upSql).toContain('FK_document_extraction_results_run');
    expect(upSql).toContain('UQ_document_parse_blocks_run_block_id');
    expect(upSql).toContain('IDX_document_parse_runs_comparison_group');

    const down = createRecordingQueryRunner();
    await migration.down(down.runner);
    expect(down.queries).toEqual([
      'DROP TABLE "document_extraction_results"',
      'DROP TABLE "document_parse_blocks"',
      'DROP TABLE "document_parse_runs"',
    ]);
  });
});
