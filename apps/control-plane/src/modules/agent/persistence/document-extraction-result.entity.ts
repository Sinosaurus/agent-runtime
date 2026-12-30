import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { GroundedCitation } from '../types/document-grounding.types';
import { DocumentParseRunEntity } from './document-parse-run.entity';

/**
 * 绑定至单次解析（parse_run_id）的关键字段提取结果与坐标引用表。
 * 预留 corrected_value / verified_at，便于业务人工核对，也为后续小模型微调/蒸馏沉淀标注数据。
 */
@Entity({ name: 'document_extraction_results' })
@Index('IDX_document_extraction_results_run', ['parseRunId'])
export class DocumentExtractionResultEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'parse_run_id', type: 'uuid' })
  parseRunId!: string;

  @ManyToOne(() => DocumentParseRunEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'parse_run_id' })
  parseRun!: DocumentParseRunEntity;

  @Column({ name: 'field_key', type: 'varchar', length: 128 })
  fieldKey!: string;

  @Column({ name: 'field_label', type: 'varchar', length: 256, nullable: true })
  fieldLabel!: string | null;

  @Column({ name: 'extracted_value', type: 'text', nullable: true })
  extractedValue!: string | null;

  @Column({ name: 'raw_value', type: 'text', nullable: true })
  rawValue!: string | null;

  @Column({ name: 'category', type: 'varchar', length: 64, nullable: true })
  category!: string | null;

  @Column({ name: 'context_note', type: 'text', nullable: true })
  contextNote!: string | null;

  @Column({ name: 'exact_quote', type: 'text', nullable: true })
  exactQuote!: string | null;

  @Column({ name: 'citations', type: 'jsonb', default: () => "'[]'::jsonb" })
  citations!: GroundedCitation[];

  @Column({ name: 'corrected_value', type: 'text', nullable: true })
  correctedValue!: string | null;

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
