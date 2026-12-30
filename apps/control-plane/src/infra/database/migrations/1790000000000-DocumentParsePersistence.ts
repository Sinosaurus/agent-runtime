import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DocumentParsePersistence1790000000000 implements MigrationInterface {
  name = 'DocumentParsePersistence1790000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "document_parse_runs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "document_id" character varying(128) NOT NULL,
        "comparison_group_id" character varying(64),
        "file_format" character varying(32) NOT NULL,
        "mime_type" character varying(128),
        "file_sha256" character varying(64) NOT NULL,
        "minio_object_key" character varying(512),
        "parser_type" character varying(32) NOT NULL,
        "parser_version" character varying(64),
        "llm_provider" character varying(32) NOT NULL,
        "llm_model" character varying(128) NOT NULL,
        "status" character varying(24) NOT NULL DEFAULT 'pending',
        "unit_count" integer NOT NULL DEFAULT 0,
        "units_meta" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "summary" text,
        "error_message" text,
        "duration_ms" integer NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "completed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "PK_document_parse_runs_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_document_parse_runs_status" CHECK ("status" IN ('pending', 'parsing', 'extracting', 'completed', 'failed'))
      )
    `);

    await queryRunner.query(
      'CREATE INDEX "IDX_document_parse_runs_document_created" ON "document_parse_runs" ("document_id", "created_at" DESC)',
    );
    await queryRunner.query(
      'CREATE INDEX "IDX_document_parse_runs_comparison_group" ON "document_parse_runs" ("comparison_group_id")',
    );

    await queryRunner.query(`
      CREATE TABLE "document_parse_blocks" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "parse_run_id" uuid NOT NULL,
        "sequence" integer NOT NULL,
        "block_id" character varying(64) NOT NULL,
        "unit_index" integer NOT NULL,
        "block_type" character varying(32) NOT NULL,
        "raw_text" text NOT NULL DEFAULT '',
        "vision_text" text,
        "locator" jsonb NOT NULL,
        "char_rects" jsonb,
        "image_object_key" character varying(512),
        "metadata" jsonb,
        CONSTRAINT "PK_document_parse_blocks_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_document_parse_blocks_run" FOREIGN KEY ("parse_run_id") REFERENCES "document_parse_runs"("id") ON DELETE CASCADE,
        CONSTRAINT "UQ_document_parse_blocks_run_block_id" UNIQUE ("parse_run_id", "block_id")
      )
    `);

    await queryRunner.query(
      'CREATE INDEX "IDX_document_parse_blocks_run_order" ON "document_parse_blocks" ("parse_run_id", "sequence")',
    );

    await queryRunner.query(`
      CREATE TABLE "document_extraction_results" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "parse_run_id" uuid NOT NULL,
        "field_key" character varying(128) NOT NULL,
        "field_label" character varying(256),
        "extracted_value" text,
        "raw_value" text,
        "category" character varying(64),
        "context_note" text,
        "exact_quote" text,
        "citations" jsonb NOT NULL DEFAULT '[]'::jsonb,
        "corrected_value" text,
        "verified_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_document_extraction_results_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_document_extraction_results_run" FOREIGN KEY ("parse_run_id") REFERENCES "document_parse_runs"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(
      'CREATE INDEX "IDX_document_extraction_results_run" ON "document_extraction_results" ("parse_run_id")',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "document_extraction_results"');
    await queryRunner.query('DROP TABLE "document_parse_blocks"');
    await queryRunner.query('DROP TABLE "document_parse_runs"');
  }
}
