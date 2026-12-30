import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import type {
  DocumentBlockType,
  NormalizedBBox,
  SourceLocator,
} from '../types/document-grounding.types';
import { DocumentParseRunEntity } from './document-parse-run.entity';

/**
 * 绑定至单次解析（parse_run_id）的版面块与多态定位索引表。
 * 二次反推定位直接查本表，无需重复上传原文件或重跑 OCR。
 */
@Entity({ name: 'document_parse_blocks' })
@Index('IDX_document_parse_blocks_run_order', ['parseRunId', 'sequence'])
@Index('UQ_document_parse_blocks_run_block_id', ['parseRunId', 'blockId'], { unique: true })
export class DocumentParseBlockEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'parse_run_id', type: 'uuid' })
  parseRunId!: string;

  @ManyToOne(() => DocumentParseRunEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'parse_run_id' })
  parseRun!: DocumentParseRunEntity;

  @Column({ name: 'sequence', type: 'int' })
  sequence!: number;

  @Column({ name: 'block_id', type: 'varchar', length: 64 })
  blockId!: string;

  @Column({ name: 'unit_index', type: 'int' })
  unitIndex!: number;

  @Column({ name: 'block_type', type: 'varchar', length: 32 })
  blockType!: DocumentBlockType;

  @Column({ name: 'raw_text', type: 'text', default: '' })
  rawText!: string;

  @Column({ name: 'vision_text', type: 'text', nullable: true })
  visionText!: string | null;

  @Column({ name: 'locator', type: 'jsonb' })
  locator!: SourceLocator;

  @Column({ name: 'char_rects', type: 'jsonb', nullable: true })
  charRects!: NormalizedBBox[] | null;

  @Column({ name: 'image_object_key', type: 'varchar', length: 512, nullable: true })
  imageObjectKey!: string | null;

  @Column({ name: 'metadata', type: 'jsonb', nullable: true })
  metadata!: Record<string, unknown> | null;
}
