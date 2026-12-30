import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import type { Client as MinioClient } from 'minio';
import { createHash, randomUUID } from 'node:crypto';
import { MINIO } from '../../infra/minio/minio.module';
import { PdfAgentGraph } from './graph/pdf-agent.graph';
import { IocContextService } from './ioc/ioc-context.service';
import { IocRulesEngine } from './ioc/ioc-rules.engine';
import type { IocExtractionRequest, IocExtractionResult } from './ioc/ioc.types';
import { LlmRouterService } from './llm/llm-router.service';
import { DocumentParserRegistry } from './pdf/document-parser.registry';
import { LocatorGrounder } from './pdf/locator-grounder';
import { ParseRunRepository, type StoredParseRunDetail } from './persistence/parse-run.repository';
import type {
  DocumentCompareRequest,
  DocumentCompareResult,
  DocumentCompareRunSummary,
  DocumentExtractionRequest,
  DocumentExtractionResult,
  DocumentLocateRequest,
  DocumentLocateResult,
  ExtractedFieldResult,
  ParsedDocument,
} from './types/document-grounding.types';

const MAX_FILE_BYTES = 25 * 1024 * 1024;

function escapeCsv(val: string | number | null | undefined): string {
  const raw = val === null || val === undefined ? '' : String(val);
  // 防御 CSV 公式注入：以 = / + / - / @ / \t / \r 开头的值加前导单引号中和
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(neutralized) ? `"${neutralized.replace(/"/g, '""')}"` : neutralized;
}

function computeAverageConfidence(fields: ExtractedFieldResult[]): number {
  const scores = fields.flatMap((f) => f.citations.map((c) => c.confidence));
  if (scores.length === 0) return 0;
  const total = scores.reduce((sum, score) => sum + score, 0);
  return Number((total / scores.length).toFixed(4));
}

/**
 * 智能体模块对外统一服务入口（供 REST Controller 与 MCP Server 共同调用）。
 * 支持多格式文档解析提取、按次绑定持久化查询、免重解析二次定位，以及多 OCR 引擎并排对比评测。
 */
@Injectable()
export class AgentService {
  constructor(
    private readonly graph: PdfAgentGraph,
    private readonly parserRegistry: DocumentParserRegistry,
    private readonly locatorGrounder: LocatorGrounder,
    private readonly iocRules: IocRulesEngine,
    private readonly iocContext: IocContextService,
    private readonly llmRouter: LlmRouterService,
    private readonly parseRunRepo: ParseRunRepository,
    private readonly appConfig: AppConfigService,
    @Optional() @Inject(MINIO) private readonly minio: MinioClient | null = null,
  ) {}

  async extractDocument(request: DocumentExtractionRequest): Promise<DocumentExtractionResult> {
    const fileBuffer = await this.resolveFileBuffer(request.fileBase64, request.minioObjectKey);
    const { parsedDocument: _parsed, ...result } = await this.graph.run({
      documentId: request.documentId,
      fileFormat: request.fileFormat ?? 'pdf',
      mimeType: request.mimeType,
      fileBuffer,
      minioObjectKey: request.minioObjectKey,
      parserType: request.parserType,
      comparisonGroupId: request.comparisonGroupId,
      fields: request.fields,
      provider: request.provider,
      enableVision: request.enableVision,
      syncToBusiness: request.syncToBusiness,
      recipientId: request.recipientId,
    });
    void _parsed;
    return result;
  }

  /**
   * 多 OCR / 解析引擎并排验证对比：对同一份文档并发执行多个 parser，
   * 各自独立落库并关联同一 comparisonGroupId，返回耗时、块数、表格/图片识别量与平均定位置信度。
   */
  async compareParsers(request: DocumentCompareRequest): Promise<DocumentCompareResult> {
    const fileFormat = request.fileFormat ?? 'pdf';
    const fileBuffer = await this.resolveFileBuffer(request.fileBase64, request.minioObjectKey);
    const comparisonGroupId = randomUUID();

    const runs: DocumentCompareRunSummary[] = await Promise.all(
      request.parsers.map(async (parserType): Promise<DocumentCompareRunSummary> => {
        const startedAt = Date.now();
        try {
          const outcome = await this.graph.run({
            documentId: request.documentId,
            fileFormat,
            mimeType: request.mimeType,
            fileBuffer,
            minioObjectKey: request.minioObjectKey,
            parserType,
            comparisonGroupId,
            fields: request.fields,
            provider: request.provider,
            enableVision: request.enableVision,
            syncToBusiness: false,
          });
          const blocks = outcome.parsedDocument.blocks;
          return {
            parseRunId: outcome.parseRunId,
            parser: outcome.parser,
            status: 'completed',
            durationMs: outcome.durationMs,
            unitCount: outcome.unitCount,
            blockCount: blocks.length,
            tableBlockCount: blocks.filter((b) => b.type === 'table_cell').length,
            imageBlockCount: blocks.filter((b) => b.type === 'image').length,
            averageConfidence: computeAverageConfidence(outcome.fields),
            fields: outcome.fields,
            summary: outcome.summary,
          };
        } catch (error) {
          return {
            parser: parserType,
            status: 'failed',
            durationMs: Date.now() - startedAt,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );

    return {
      comparisonGroupId,
      documentId: request.documentId,
      fileFormat,
      runs,
    };
  }

  /**
   * 反推原文定位：
   * - 传入 parseRunId 时，直接从数据库读取该次解析绑定的 blocks 索引反推，秒级返回；
   * - 否则按文件内容现场解析并反推。
   */
  async locateInDocument(request: DocumentLocateRequest): Promise<DocumentLocateResult> {
    let parsed: ParsedDocument;

    if (request.parseRunId?.trim()) {
      parsed = await this.parseRunRepo.loadParsedDocument(request.parseRunId.trim());
    } else {
      if (!request.documentId?.trim()) {
        throw new BadRequestException('documentId is required when parseRunId is not provided');
      }
      const fileBuffer = await this.resolveFileBuffer(request.fileBase64, request.minioObjectKey);
      parsed = await this.parserRegistry.parse(
        {
          documentId: request.documentId,
          fileFormat: request.fileFormat ?? 'pdf',
          buffer: fileBuffer,
        },
        request.parserType,
      );
    }

    return {
      parseRunId: request.parseRunId,
      documentId: parsed.documentId,
      fileFormat: parsed.fileFormat,
      unitCount: parsed.unitCount,
      parser: parsed.parser,
      results: request.queries.map((query) => ({
        query,
        citations: this.locatorGrounder.ground({
          document: parsed,
          exactQuote: query,
        }),
      })),
    };
  }

  /**
   * 首批核心场景：规则为主、大模型为辅的 IOC（IP/域名/URL/Hash）抽取流水线（v1.1 §7）。
   * 支持传 parseRunId 直接复用已落库解析块重跑规则，无需重复 OCR；高亮精确到字符级 bbox。
   */
  async extractIocs(request: IocExtractionRequest): Promise<IocExtractionResult> {
    const startedAt = Date.now();
    let parsed: ParsedDocument;
    let parseRunId = request.parseRunId?.trim();
    const resolvedModel = this.llmRouter.resolveConfig('extraction', request.provider);
    const createdNewRun = !parseRunId;

    if (parseRunId) {
      parsed = await this.parseRunRepo.loadParsedDocument(parseRunId);
    } else {
      const fileFormat = request.fileFormat ?? 'pdf';
      const fileBuffer = await this.resolveFileBuffer(request.fileBase64, request.minioObjectKey);
      const resolvedParser = this.parserRegistry.resolveParserType(fileFormat, request.parserType);
      const fileSha256 = createHash('sha256').update(fileBuffer).digest('hex');

      parseRunId = await this.parseRunRepo.createRun({
        documentId: request.documentId,
        fileFormat,
        mimeType: request.mimeType,
        fileSha256,
        minioObjectKey: request.minioObjectKey,
        parserType: resolvedParser,
        llmProvider: resolvedModel.provider,
        llmModel: resolvedModel.modelName,
      });

      try {
        parsed = await this.parserRegistry.parse(
          {
            documentId: request.documentId,
            fileFormat,
            mimeType: request.mimeType,
            buffer: fileBuffer,
          },
          resolvedParser,
        );
      } catch (error) {
        await this.parseRunRepo.failRun(
          parseRunId,
          error instanceof Error ? error.message : String(error),
          Date.now() - startedAt,
        );
        throw error;
      }
    }

    try {
      const ruleOutput = this.iocRules.extract(parsed, {
        includeUrls: request.includeUrls,
        allowlistDomains: request.allowlistDomains,
      });

      let iocs = ruleOutput.iocs;
      let contextJudgeUsed = false;
      if (request.enableContextJudge !== false) {
        const enriched = await this.iocContext.enrichContext(iocs, request.provider);
        iocs = enriched.iocs;
        contextJudgeUsed = enriched.used;
      }

      const durationMs = Date.now() - startedAt;
      if (createdNewRun) {
        const persistedFields: ExtractedFieldResult[] = iocs.map((ioc) => ({
          key: ioc.type,
          label: ioc.id,
          value: ioc.value,
          rawValue: ioc.occurrences[0]?.raw ?? ioc.value,
          category: ioc.context?.verdict ?? ioc.status,
          contextNote: ioc.context?.reason ?? (ioc.tags.length > 0 ? ioc.tags.join(',') : null),
          exactQuote: ioc.occurrences[0]?.raw ?? ioc.value,
          citations: ioc.occurrences.map((occ) => ({
            unitIndex: occ.unitIndex,
            blockIds: [occ.anchorId],
            locators: occ.locators,
            page: occ.page,
            bboxes: occ.bboxes,
            mergedBbox: occ.mergedBbox,
            matchedText: occ.raw,
            confidence: ioc.confidence,
            matchStrategy: 'exact',
          })),
        }));

        await this.parseRunRepo.completeRun({
          parseRunId,
          parsedDocument: parsed,
          fields: persistedFields,
          summary: `IOC 抽取完成：有效 ${iocs.length} 条（已校验 ${ruleOutput.summary.verified}，待复核 ${ruleOutput.summary.needsReview}），已过滤误报 ${ruleOutput.summary.filtered} 条`,
          durationMs,
        });
      }

      return {
        parseRunId,
        documentId: parsed.documentId,
        fileFormat: parsed.fileFormat,
        unitCount: parsed.unitCount,
        parser: parsed.parser,
        contextJudgeUsed,
        durationMs,
        summary: ruleOutput.summary,
        iocs,
        filtered: ruleOutput.filtered,
      };
    } catch (error) {
      if (createdNewRun) {
        await this.parseRunRepo
          .failRun(
            parseRunId,
            error instanceof Error ? error.message : String(error),
            Date.now() - startedAt,
          )
          .catch(() => undefined);
      }
      throw error;
    }
  }

  getParseRun(parseRunId: string): Promise<StoredParseRunDetail> {
    return this.parseRunRepo.getRunDetail(parseRunId);
  }

  async exportParseRunAsCsv(parseRunId: string): Promise<string> {
    const detail = await this.parseRunRepo.getRunDetail(parseRunId);
    const header = ['key', 'value', 'rawValue', 'category', 'page', 'bbox', 'exactQuote'].join(',');
    const rows = detail.fields.map((f) => {
      const firstCite = f.citations[0];
      return [
        escapeCsv(f.key),
        escapeCsv(f.value),
        escapeCsv(f.rawValue),
        escapeCsv(f.category),
        escapeCsv(firstCite?.page ?? firstCite?.unitIndex ?? ''),
        escapeCsv(firstCite?.mergedBbox ? JSON.stringify(firstCite.mergedBbox) : ''),
        escapeCsv(f.exactQuote),
      ].join(',');
    });
    return [header, ...rows].join('\n');
  }

  private async resolveFileBuffer(fileBase64?: string, minioObjectKey?: string): Promise<Buffer> {
    if (fileBase64?.trim()) {
      const cleaned = fileBase64.includes(',') ? (fileBase64.split(',')[1] ?? '') : fileBase64;
      const buf = Buffer.from(cleaned.trim(), 'base64');
      if (buf.byteLength > MAX_FILE_BYTES) {
        throw new BadRequestException(
          `File exceeds maximum allowed size (${MAX_FILE_BYTES} bytes)`,
        );
      }
      return buf;
    }

    if (minioObjectKey?.trim()) {
      const normalizedKey = minioObjectKey.trim();
      if (normalizedKey.startsWith('/') || normalizedKey.includes('..')) {
        throw new BadRequestException('Invalid MinIO objectKey');
      }
      if (!this.minio) {
        throw new BadRequestException('MinIO is disabled; provide fileBase64 instead');
      }
      const bucket = this.appConfig.current.minio.bucket;
      const stream = await this.minio.getObject(bucket, normalizedKey);
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const chunk of stream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_FILE_BYTES) {
          if (typeof (stream as { destroy?: () => void }).destroy === 'function') {
            (stream as { destroy: () => void }).destroy();
          }
          throw new BadRequestException(
            `MinIO object exceeds maximum allowed size (${MAX_FILE_BYTES} bytes)`,
          );
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks);
    }

    throw new BadRequestException('Either fileBase64 or minioObjectKey must be provided');
  }
}
