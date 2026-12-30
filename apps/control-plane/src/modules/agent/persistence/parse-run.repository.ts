import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import type { Repository } from 'typeorm';
import type {
  DocumentFormat,
  DocumentParserType,
  ExtractedFieldResult,
  LlmProviderName,
  ParsedDocument,
} from '../types/document-grounding.types';
import { DocumentExtractionResultEntity } from './document-extraction-result.entity';
import { DocumentParseBlockEntity } from './document-parse-block.entity';
import { DocumentParseRunEntity } from './document-parse-run.entity';

export interface CreateParseRunInput {
  documentId: string;
  comparisonGroupId?: string;
  fileFormat: DocumentFormat;
  mimeType?: string;
  fileSha256: string;
  minioObjectKey?: string;
  parserType: DocumentParserType;
  llmProvider: LlmProviderName;
  llmModel: string;
}

export interface CompleteParseRunInput {
  parseRunId: string;
  parsedDocument: ParsedDocument;
  fields: ExtractedFieldResult[];
  summary?: string;
  durationMs: number;
}

export interface StoredParseRunDetail {
  run: DocumentParseRunEntity;
  fields: ExtractedFieldResult[];
  blockCount: number;
}

interface MemoryStoredRun {
  run: DocumentParseRunEntity;
  parsedDocument?: ParsedDocument;
  fields: ExtractedFieldResult[];
}

const MAX_MEMORY_RUNS = 200;

/**
 * 解析任务持久化仓储：将解析块索引、提取结果与每次 parseRunId 严格绑定。
 * 生产/联调环境写入 PostgreSQL；本地 LOCAL_STANDALONE=true 无数据库模式下自动降级为有界进程内存存储。
 */
@Injectable()
export class ParseRunRepository {
  private readonly memoryRuns = new Map<string, MemoryStoredRun>();

  constructor(
    @Optional()
    @InjectRepository(DocumentParseRunEntity)
    private readonly runRepo?: Repository<DocumentParseRunEntity>,
    @Optional()
    @InjectRepository(DocumentParseBlockEntity)
    private readonly blockRepo?: Repository<DocumentParseBlockEntity>,
    @Optional()
    @InjectRepository(DocumentExtractionResultEntity)
    private readonly resultRepo?: Repository<DocumentExtractionResultEntity>,
  ) {}

  async createRun(input: CreateParseRunInput): Promise<string> {
    if (!this.runRepo) {
      if (this.memoryRuns.size >= MAX_MEMORY_RUNS) {
        const oldestKey = this.memoryRuns.keys().next().value;
        if (oldestKey) this.memoryRuns.delete(oldestKey);
      }
      const id = randomUUID();
      const now = new Date();
      const run: DocumentParseRunEntity = {
        id,
        documentId: input.documentId,
        comparisonGroupId: input.comparisonGroupId ?? null,
        fileFormat: input.fileFormat,
        mimeType: input.mimeType ?? null,
        fileSha256: input.fileSha256,
        minioObjectKey: input.minioObjectKey ?? null,
        parserType: input.parserType,
        parserVersion: null,
        llmProvider: input.llmProvider,
        llmModel: input.llmModel,
        status: 'parsing',
        unitCount: 0,
        unitsMeta: [],
        summary: null,
        errorMessage: null,
        durationMs: 0,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      };
      this.memoryRuns.set(id, { run, fields: [] });
      return id;
    }

    const entity = this.runRepo.create({
      documentId: input.documentId,
      comparisonGroupId: input.comparisonGroupId ?? null,
      fileFormat: input.fileFormat,
      mimeType: input.mimeType ?? null,
      fileSha256: input.fileSha256,
      minioObjectKey: input.minioObjectKey ?? null,
      parserType: input.parserType,
      llmProvider: input.llmProvider,
      llmModel: input.llmModel,
      status: 'parsing',
      unitCount: 0,
      unitsMeta: [],
      durationMs: 0,
    });
    const saved = await this.runRepo.save(entity);
    return saved.id;
  }

  async completeRun(input: CompleteParseRunInput): Promise<void> {
    if (!this.runRepo || !this.blockRepo || !this.resultRepo) {
      const record = this.memoryRuns.get(input.parseRunId);
      if (!record) return;
      const now = new Date();
      record.run.status = 'completed';
      record.run.parserVersion = input.parsedDocument.parserVersion ?? null;
      record.run.unitCount = input.parsedDocument.unitCount;
      record.run.unitsMeta = input.parsedDocument.units;
      record.run.summary = input.summary ?? null;
      record.run.durationMs = input.durationMs;
      record.run.updatedAt = now;
      record.run.completedAt = now;
      record.parsedDocument = input.parsedDocument;
      record.fields = input.fields;
      return;
    }

    await this.runRepo.manager.connection.transaction(async (manager) => {
      if (input.parsedDocument.blocks.length > 0) {
        const txBlockRepo = manager.getRepository(DocumentParseBlockEntity);
        const blockEntities = input.parsedDocument.blocks.map((block, index) =>
          txBlockRepo.create({
            parseRunId: input.parseRunId,
            sequence: index,
            blockId: block.blockId,
            unitIndex: block.unitIndex,
            blockType: block.type,
            rawText: block.text,
            visionText: block.visionText ?? null,
            locator: block.locator,
            charRects: block.charRects ?? null,
            imageObjectKey: null,
            metadata: block.metadata ?? null,
          }),
        );
        await txBlockRepo.save(blockEntities, { chunk: 200 });
      }

      if (input.fields.length > 0) {
        const txResultRepo = manager.getRepository(DocumentExtractionResultEntity);
        const resultEntities = input.fields.map((field) =>
          txResultRepo.create({
            parseRunId: input.parseRunId,
            fieldKey: field.key,
            fieldLabel: field.label ?? null,
            extractedValue: field.value,
            rawValue: field.rawValue ?? null,
            category: field.category ?? null,
            contextNote: field.contextNote ?? null,
            exactQuote: field.exactQuote,
            citations: field.citations,
          }),
        );
        await txResultRepo.save(resultEntities, { chunk: 200 });
      }

      // 子表全部写入成功后再更新主记录为 completed，避免出现无块/无结果的半完成状态
      await manager.getRepository(DocumentParseRunEntity).update(input.parseRunId, {
        status: 'completed',
        parserVersion: input.parsedDocument.parserVersion ?? null,
        unitCount: input.parsedDocument.unitCount,
        unitsMeta: input.parsedDocument.units,
        summary: input.summary ?? null,
        durationMs: input.durationMs,
        completedAt: new Date(),
      });
    });
  }

  async failRun(parseRunId: string, errorMessage: string, durationMs: number): Promise<void> {
    if (!this.runRepo) {
      const record = this.memoryRuns.get(parseRunId);
      if (!record) return;
      const now = new Date();
      record.run.status = 'failed';
      record.run.errorMessage = errorMessage.slice(0, 4000);
      record.run.durationMs = durationMs;
      record.run.updatedAt = now;
      record.run.completedAt = now;
      return;
    }

    await this.runRepo.update(parseRunId, {
      status: 'failed',
      errorMessage: errorMessage.slice(0, 4000),
      durationMs,
      completedAt: new Date(),
    });
  }

  async getRunDetail(parseRunId: string): Promise<StoredParseRunDetail> {
    if (!this.runRepo || !this.blockRepo || !this.resultRepo) {
      const record = this.memoryRuns.get(parseRunId);
      if (!record) throw new NotFoundException(`Parse run "${parseRunId}" not found`);
      return {
        run: record.run,
        fields: record.fields,
        blockCount: record.parsedDocument?.blocks.length ?? 0,
      };
    }

    const run = await this.runRepo.findOne({ where: { id: parseRunId } });
    if (!run) throw new NotFoundException(`Parse run "${parseRunId}" not found`);

    const [results, blockCount] = await Promise.all([
      this.resultRepo.find({ where: { parseRunId }, order: { createdAt: 'ASC' } }),
      this.blockRepo.count({ where: { parseRunId } }),
    ]);

    return {
      run,
      blockCount,
      fields: results.map((row) => ({
        key: row.fieldKey,
        label: row.fieldLabel ?? undefined,
        value: row.extractedValue,
        rawValue: row.rawValue ?? undefined,
        category: row.category ?? undefined,
        contextNote: row.contextNote ?? undefined,
        exactQuote: row.exactQuote,
        citations: row.citations,
      })),
    };
  }

  async loadParsedDocument(parseRunId: string): Promise<ParsedDocument> {
    if (!this.runRepo || !this.blockRepo) {
      const record = this.memoryRuns.get(parseRunId);
      if (!record?.parsedDocument) {
        throw new NotFoundException(`Parse run "${parseRunId}" not found`);
      }
      return record.parsedDocument;
    }

    const run = await this.runRepo.findOne({ where: { id: parseRunId } });
    if (!run) throw new NotFoundException(`Parse run "${parseRunId}" not found`);

    const blocks = await this.blockRepo.find({
      where: { parseRunId },
      order: { sequence: 'ASC' },
    });

    return {
      documentId: run.documentId,
      fileFormat: run.fileFormat,
      mimeType: run.mimeType ?? undefined,
      unitCount: run.unitCount,
      units: run.unitsMeta,
      parser: run.parserType,
      parserVersion: run.parserVersion ?? undefined,
      blocks: blocks.map((b) => ({
        blockId: b.blockId,
        unitIndex: b.unitIndex,
        type: b.blockType,
        text: b.rawText,
        visionText: b.visionText ?? undefined,
        locator: b.locator,
        charRects: b.charRects ?? undefined,
        metadata: b.metadata ?? undefined,
      })),
    };
  }

  async listByComparisonGroup(comparisonGroupId: string): Promise<DocumentParseRunEntity[]> {
    if (!this.runRepo) {
      return Array.from(this.memoryRuns.values())
        .map((entry) => entry.run)
        .filter((run) => run.comparisonGroupId === comparisonGroupId);
    }
    return this.runRepo.find({
      where: { comparisonGroupId },
      order: { createdAt: 'ASC' },
    });
  }
}
