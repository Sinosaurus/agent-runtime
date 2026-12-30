import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  DocumentFormat,
  DocumentParserType,
  DocumentUnitInfo,
  LlmProviderName,
  ParseRunStatus,
} from '../types/document-grounding.types';

/**
 * 每次文档解析任务的不可变快照主表：
 * 同一份 document_id 可多次重跑或用不同 OCR 引擎并排对比，通过 parse_run_id（主键）严格隔离绑定。
 */
@Entity({ name: 'document_parse_runs' })
@Index('IDX_document_parse_runs_document_created', ['documentId', 'createdAt'])
@Index('IDX_document_parse_runs_comparison_group', ['comparisonGroupId'])
export class DocumentParseRunEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'document_id', type: 'varchar', length: 128 })
  documentId!: string;

  @Column({ name: 'comparison_group_id', type: 'varchar', length: 64, nullable: true })
  comparisonGroupId!: string | null;

  @Column({ name: 'file_format', type: 'varchar', length: 32 })
  fileFormat!: DocumentFormat;

  @Column({ name: 'mime_type', type: 'varchar', length: 128, nullable: true })
  mimeType!: string | null;

  @Column({ name: 'file_sha256', type: 'varchar', length: 64 })
  fileSha256!: string;

  @Column({ name: 'minio_object_key', type: 'varchar', length: 512, nullable: true })
  minioObjectKey!: string | null;

  @Column({ name: 'parser_type', type: 'varchar', length: 32 })
  parserType!: DocumentParserType;

  @Column({ name: 'parser_version', type: 'varchar', length: 64, nullable: true })
  parserVersion!: string | null;

  @Column({ name: 'llm_provider', type: 'varchar', length: 32 })
  llmProvider!: LlmProviderName;

  @Column({ name: 'llm_model', type: 'varchar', length: 128 })
  llmModel!: string;

  @Column({ name: 'status', type: 'varchar', length: 24, default: 'pending' })
  status!: ParseRunStatus;

  @Column({ name: 'unit_count', type: 'int', default: 0 })
  unitCount!: number;

  @Column({ name: 'units_meta', type: 'jsonb', default: () => "'[]'::jsonb" })
  unitsMeta!: DocumentUnitInfo[];

  @Column({ name: 'summary', type: 'text', nullable: true })
  summary!: string | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage!: string | null;

  @Column({ name: 'duration_ms', type: 'int', default: 0 })
  durationMs!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;
}
