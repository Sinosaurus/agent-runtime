import { Injectable } from '@nestjs/common';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BusinessService } from '../../business/business.service';
import { LlmRouterService } from '../llm/llm-router.service';
import { DocumentParserRegistry } from '../pdf/document-parser.registry';
import { getEffectiveBlockText, LocatorGrounder } from '../pdf/locator-grounder';
import { VisionEnricherService } from '../pdf/vision-enricher.service';
import { ParseRunRepository } from '../persistence/parse-run.repository';
import {
  buildDocumentExtractionUserPrompt,
  DOCUMENT_EXTRACTION_SYSTEM_PROMPT,
} from '../prompts/document-extraction.prompt';
import type {
  DocumentBlock,
  DocumentExtractionResult,
  DocumentFormat,
  DocumentParserType,
  ExtractedFieldResult,
  ExtractionFieldSpec,
  LlmProviderName,
  ParsedDocument,
} from '../types/document-grounding.types';

const MAX_CHUNK_CHARS = 24_000;
const CHUNK_OVERLAP_BLOCKS = 2;
const CHUNK_CONCURRENCY = 2;

const RawFieldExtractionSchema = z.object({
  summary: z.string().describe('对当前片段或文档核心内容的 1~2 句简短摘要'),
  fields: z.array(
    z.object({
      key: z.string().describe('对应请求中的字段 key'),
      value: z
        .string()
        .nullable()
        .describe('标准化清洗或跨行拼接后的提取值，当前分片未提及则为 null'),
      rawValue: z
        .string()
        .nullable()
        .optional()
        .describe('原文中的原始写法（保留 hxxp[:] / [.] 等去污格式）'),
      category: z
        .string()
        .nullable()
        .optional()
        .describe(
          '语义分类，如 malicious_c2 / malware_download / phishing / sample_hash / benign_reference / business_entity / unknown',
        ),
      hashType: z
        .enum(['MD5', 'SHA1', 'SHA256'])
        .nullable()
        .optional()
        .describe('仅当提取项为 Hash 摘要时标注 MD5 / SHA1 / SHA256，否则为 null'),
      contextNote: z
        .string()
        .nullable()
        .optional()
        .describe('一句话说明该提取项在文档中的角色或业务上下文'),
      sourceBlockIds: z
        .array(z.string())
        .describe('支撑该提取项的全部原文块 blockId 列表（跨行时按顺序列出全部块）'),
      exactQuote: z
        .string()
        .nullable()
        .describe('从文档块中逐字摘录的最短原文证据片段（禁止改写），用于精确定位原文位置'),
    }),
  ),
});

type RawFieldExtraction = z.infer<typeof RawFieldExtractionSchema>;

const DocumentAgentState = Annotation.Root({
  parseRunId: Annotation<string>(),
  documentId: Annotation<string>(),
  fileFormat: Annotation<DocumentFormat>(),
  mimeType: Annotation<string | undefined>(),
  fileBuffer: Annotation<Buffer>(),
  parserType: Annotation<DocumentParserType>(),
  fieldSpecs: Annotation<ExtractionFieldSpec[]>(),
  provider: Annotation<LlmProviderName>(),
  enableVision: Annotation<boolean>(),
  syncToBusiness: Annotation<boolean>(),
  recipientId: Annotation<string | undefined>(),
  parsedDocument: Annotation<ParsedDocument | undefined>(),
  rawExtraction: Annotation<RawFieldExtraction | undefined>(),
  groundedFields: Annotation<ExtractedFieldResult[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
});

export interface RunDocumentAgentGraphInput {
  documentId: string;
  fileFormat: DocumentFormat;
  mimeType?: string;
  fileBuffer: Buffer;
  minioObjectKey?: string;
  parserType?: DocumentParserType;
  comparisonGroupId?: string;
  fields: ExtractionFieldSpec[];
  provider?: LlmProviderName;
  enableVision?: boolean;
  syncToBusiness?: boolean;
  recipientId?: string;
}

/**
 * 按字符预算切分文档块，并保留相邻分片的重叠块（CHUNK_OVERLAP_BLOCKS），
 * 防止跨行 URL、Hash 或长句子恰好落在分片边界而被截断。
 */
export function splitBlocksIntoChunks(
  blocks: DocumentBlock[],
  maxChars: number,
  overlapBlocks = CHUNK_OVERLAP_BLOCKS,
): DocumentBlock[][] {
  const chunks: DocumentBlock[][] = [];
  let current: DocumentBlock[] = [];
  let currentChars = 0;

  for (const block of blocks) {
    const line = `[${block.blockId} | unit=${block.unitIndex} | type=${block.type}] ${getEffectiveBlockText(block)}\n`;
    if (current.length > 0 && currentChars + line.length > maxChars) {
      chunks.push(current);
      const overlap = overlapBlocks > 0 ? current.slice(-overlapBlocks) : [];
      current = [...overlap];
      currentChars = overlap.reduce(
        (sum, b) =>
          sum +
          `[${b.blockId} | unit=${b.unitIndex} | type=${b.type}] ${getEffectiveBlockText(b)}\n`
            .length,
        0,
      );
    }
    current.push(block);
    currentChars += line.length;
  }

  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * 基于 LangGraph 的多格式文档解析、分片并发提取、多态定位反推与按次持久化状态图：
 * createRun -> parseDocument -> enrichVision -> extractFields(Map-Reduce) -> groundCitations -> persistRun -> syncBusiness
 */
@Injectable()
export class PdfAgentGraph {
  private readonly logger: LoggerApi;
  private readonly compiledGraph;

  constructor(
    private readonly parserRegistry: DocumentParserRegistry,
    private readonly visionEnricher: VisionEnricherService,
    private readonly llmRouter: LlmRouterService,
    private readonly locatorGrounder: LocatorGrounder,
    private readonly parseRunRepo: ParseRunRepository,
    private readonly business: BusinessService,
    private readonly appConfig: AppConfigService,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(PdfAgentGraph.name);
    this.compiledGraph = this.buildGraph();
  }

  async run(
    input: RunDocumentAgentGraphInput,
  ): Promise<DocumentExtractionResult & { parsedDocument: ParsedDocument }> {
    const startedAt = Date.now();
    const resolvedModel = this.llmRouter.resolveConfig('extraction', input.provider);
    const resolvedParser = this.parserRegistry.resolveParserType(
      input.fileFormat,
      input.parserType,
    );
    const fileSha256 = createHash('sha256').update(input.fileBuffer).digest('hex');

    const parseRunId = await this.parseRunRepo.createRun({
      documentId: input.documentId,
      comparisonGroupId: input.comparisonGroupId,
      fileFormat: input.fileFormat,
      mimeType: input.mimeType,
      fileSha256,
      minioObjectKey: input.minioObjectKey,
      parserType: resolvedParser,
      llmProvider: resolvedModel.provider,
      llmModel: resolvedModel.modelName,
    });

    try {
      const finalState = await this.compiledGraph.invoke({
        parseRunId,
        documentId: input.documentId,
        fileFormat: input.fileFormat,
        mimeType: input.mimeType,
        fileBuffer: input.fileBuffer,
        parserType: resolvedParser,
        fieldSpecs: input.fields,
        provider: resolvedModel.provider,
        enableVision: input.enableVision ?? this.appConfig.current.ocr.figureInterpretation,
        syncToBusiness: input.syncToBusiness ?? false,
        recipientId: input.recipientId,
      });

      if (!finalState.parsedDocument) {
        throw new Error(`Document parsing failed for document ${input.documentId}`);
      }

      const durationMs = Date.now() - startedAt;
      await this.parseRunRepo.completeRun({
        parseRunId,
        parsedDocument: finalState.parsedDocument,
        fields: finalState.groundedFields,
        summary: finalState.rawExtraction?.summary,
        durationMs,
      });

      // 确保按次解析结果完全持久化成功后再触发业务同步通知
      let businessSynced = false;
      if (input.syncToBusiness) {
        const receipt = await this.business.syncExtractionResult({
          documentId: input.documentId,
          summary: finalState.rawExtraction?.summary,
          fieldCount: finalState.groundedFields.length,
          recipientId: input.recipientId,
        });
        businessSynced = receipt.synced;
      }

      return {
        parseRunId,
        comparisonGroupId: input.comparisonGroupId,
        documentId: input.documentId,
        fileFormat: input.fileFormat,
        unitCount: finalState.parsedDocument.unitCount,
        parser: finalState.parsedDocument.parser,
        provider: resolvedModel.provider,
        durationMs,
        fields: finalState.groundedFields,
        summary: finalState.rawExtraction?.summary,
        businessSynced,
        parsedDocument: finalState.parsedDocument,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : String(error);
      await this.parseRunRepo.failRun(parseRunId, message, durationMs);
      throw error;
    }
  }

  private buildGraph() {
    return new StateGraph(DocumentAgentState)
      .addNode('parseDocument', async (state) => {
        const parsedDocument = await this.parserRegistry.parse(
          {
            documentId: state.documentId,
            fileFormat: state.fileFormat,
            mimeType: state.mimeType,
            buffer: state.fileBuffer,
          },
          state.parserType,
        );
        this.logger.info('document parsed into indexed blocks', {
          parseRunId: state.parseRunId,
          documentId: state.documentId,
          fileFormat: state.fileFormat,
          unitCount: parsedDocument.unitCount,
          blockCount: parsedDocument.blocks.length,
          parser: parsedDocument.parser,
        });
        return { parsedDocument };
      })
      .addNode('enrichVision', async (state) => {
        if (!state.enableVision || !state.parsedDocument) return {};
        const enriched = await this.visionEnricher.enrichImageBlocks(
          state.parsedDocument,
          state.provider,
        );
        return { parsedDocument: enriched };
      })
      .addNode('extractFields', async (state) => {
        if (!state.parsedDocument) return {};
        const model = this.llmRouter
          .getChatModel('extraction', { provider: state.provider })
          .withStructuredOutput(RawFieldExtractionSchema);

        const chunks = splitBlocksIntoChunks(state.parsedDocument.blocks, MAX_CHUNK_CHARS);
        this.logger.info('running chunked structured extraction', {
          parseRunId: state.parseRunId,
          chunkCount: chunks.length,
          provider: state.provider,
        });

        const chunkResults: RawFieldExtraction[] = [];
        for (let i = 0; i < chunks.length; i += CHUNK_CONCURRENCY) {
          const batch = chunks.slice(i, i + CHUNK_CONCURRENCY);
          // oxlint-disable-next-line eslint/no-await-in-loop -- intentional bounded concurrency for LLM rate limits.
          const batchOutputs = await Promise.all(
            batch.map(async (chunkBlocks, offset) => {
              const chunkIndex = i + offset + 1;
              const documentContext = chunkBlocks
                .map(
                  (block) =>
                    `[${block.blockId} | unit=${block.unitIndex} | type=${block.type}] ${getEffectiveBlockText(block)}`,
                )
                .join('\n');

              return model.invoke([
                ['system', DOCUMENT_EXTRACTION_SYSTEM_PROMPT],
                [
                  'human',
                  buildDocumentExtractionUserPrompt({
                    documentId: state.documentId,
                    fileFormat: state.fileFormat,
                    chunkIndex,
                    totalChunks: chunks.length,
                    fieldSpecs: state.fieldSpecs,
                    documentContext,
                  }),
                ],
              ]);
            }),
          );
          chunkResults.push(...batchOutputs);
        }

        const mergedFields: RawFieldExtraction['fields'] = [];
        const seen = new Set<string>();
        for (const chunkResult of chunkResults) {
          for (const field of chunkResult.fields) {
            if (!field.value || !field.value.trim()) continue;
            const dedupeKey = `${field.key}::${field.value.trim()}::${field.sourceBlockIds.join(',')}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            mergedFields.push(field);
          }
        }

        const summary = chunkResults
          .map((r) => r.summary.trim())
          .filter(Boolean)
          .slice(0, 3)
          .join(' ');

        return {
          rawExtraction: {
            summary,
            fields: mergedFields,
          },
        };
      })
      .addNode('groundCitations', async (state) => {
        if (!state.parsedDocument || !state.rawExtraction) return { groundedFields: [] };
        const parsedDocument = state.parsedDocument;
        const labelByKey = new Map(state.fieldSpecs.map((f) => [f.key, f.label]));

        const groundedFields: ExtractedFieldResult[] = state.rawExtraction.fields.map((item) => ({
          key: item.key,
          label: labelByKey.get(item.key),
          value: item.value,
          rawValue: item.rawValue ?? null,
          category: item.category ?? null,
          hashType: item.hashType ?? null,
          contextNote: item.contextNote ?? null,
          exactQuote: item.exactQuote,
          citations: this.locatorGrounder.ground({
            document: parsedDocument,
            exactQuote: item.exactQuote,
            sourceBlockIds: item.sourceBlockIds,
          }),
        }));

        return { groundedFields };
      })
      .addEdge(START, 'parseDocument')
      .addEdge('parseDocument', 'enrichVision')
      .addEdge('enrichVision', 'extractFields')
      .addEdge('extractFields', 'groundCitations')
      .addEdge('groundCitations', END)
      .compile();
  }
}
