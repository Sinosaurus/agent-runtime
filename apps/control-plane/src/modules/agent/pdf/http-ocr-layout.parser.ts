import { Injectable } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import type {
  DocumentBlock,
  DocumentBlockType,
  DocumentFormat,
  DocumentParserType,
  DocumentUnitInfo,
  NormalizedBBox,
  ParsedDocument,
  SourceLocator,
} from '../types/document-grounding.types';
import type { DocumentParseInput } from './document-parser.interface';
import { clamp01 } from './locator-grounder';

type RemoteOcrEngine = Exclude<DocumentParserType, 'pdfjs' | 'plain-text'>;

interface RemoteOcrBlock {
  blockId?: string;
  page?: number;
  unitIndex?: number;
  type?: DocumentBlockType;
  text?: string;
  bbox?: [number, number, number, number];
  charRects?: [number, number, number, number][];
  locator?: SourceLocator;
  imageBase64?: string;
  metadata?: Record<string, unknown>;
}

interface RemoteOcrResponse {
  unitCount?: number;
  pageCount?: number;
  units?: DocumentUnitInfo[];
  pages?: Array<{ page: number; width: number; height: number }>;
  blocks: RemoteOcrBlock[];
  parserVersion?: string;
}

const REMOTE_SUPPORTED_FORMATS: readonly DocumentFormat[] = [
  'pdf',
  'image',
  'docx',
  'xlsx',
  'pptx',
];

/**
 * 统一外部 OCR / 版面分析解析适配器：
 * 支持按引擎类型（http / mineru / paddleocr / glm-layout）读取各自 Apollo 端点配置并归一化为统一 ParsedDocument，
 * 便于在验证阶段对同一份复杂文档并排对比不同 OCR 引擎的效果与 bbox 精度。
 */
@Injectable()
export class HttpOcrLayoutParser {
  private readonly logger: LoggerApi;

  constructor(
    private readonly appConfig: AppConfigService,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(HttpOcrLayoutParser.name);
  }

  readonly supportedFormats = REMOTE_SUPPORTED_FORMATS;

  async parseWithEngine(
    engine: RemoteOcrEngine,
    input: DocumentParseInput,
  ): Promise<ParsedDocument> {
    const endpoint = this.resolveEndpoint(engine);
    const url = new URL(endpoint.parsePath, endpoint.baseUrl).toString();
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (endpoint.apiKey.trim()) {
      headers.authorization = `Bearer ${endpoint.apiKey.trim()}`;
    }

    this.logger.info('calling external OCR layout engine', {
      engine,
      documentId: input.documentId,
      fileFormat: input.fileFormat,
      url,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), endpoint.timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          documentId: input.documentId,
          fileFormat: input.fileFormat,
          mimeType: input.mimeType,
          fileBase64: input.buffer.toString('base64'),
          extractTables: true,
          extractImages: true,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`OCR engine "${engine}" responded with status ${response.status}`);
      }

      const payload = (await response.json()) as RemoteOcrResponse;
      if (!Array.isArray(payload.blocks)) {
        throw new Error(
          `OCR engine "${engine}" returned malformed payload: blocks must be an array`,
        );
      }

      const units: DocumentUnitInfo[] =
        payload.units ??
        (payload.pages ?? []).map((p) => ({ index: p.page, width: p.width, height: p.height }));
      const unitMap = new Map<number, DocumentUnitInfo>(units.map((u) => [u.index, u]));

      const blocks: DocumentBlock[] = payload.blocks.map((raw, index) => {
        const unitIndex = raw.unitIndex ?? raw.page ?? 1;
        const unitInfo = unitMap.get(unitIndex);
        const locator = this.resolveLocator(raw, unitIndex, unitInfo);

        return {
          blockId: raw.blockId ?? `u${unitIndex}_b${index + 1}`,
          unitIndex,
          type: raw.type ?? 'text',
          textSource: 'ocr',
          text: raw.text ?? '',
          charRects: raw.charRects?.map((rect) => this.normalizeBBox(rect, unitInfo)),
          locator,
          imageBase64: raw.imageBase64,
          metadata: raw.metadata,
        };
      });

      const maxBlockUnit = blocks.reduce((max, b) => (b.unitIndex > max ? b.unitIndex : max), 0);
      const unitCount =
        payload.unitCount ?? payload.pageCount ?? Math.max(units.length, maxBlockUnit);

      return {
        documentId: input.documentId,
        fileFormat: input.fileFormat,
        mimeType: input.mimeType,
        unitCount,
        units,
        blocks,
        parser: engine,
        parserVersion: payload.parserVersion,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private resolveEndpoint(engine: RemoteOcrEngine): {
    baseUrl: string;
    parsePath: string;
    apiKey: string;
    timeoutMs: number;
  } {
    const ocr = this.appConfig.current.ocr;
    switch (engine) {
      case 'mineru':
        if (!ocr.mineru.enabled) {
          throw new Error('MinerU OCR engine is disabled (set ocr.mineru.enabled=true)');
        }
        return ocr.mineru;
      case 'paddleocr':
        if (!ocr.paddleocr.enabled) {
          throw new Error('PaddleOCR engine is disabled (set ocr.paddleocr.enabled=true)');
        }
        return ocr.paddleocr;
      case 'glm-layout':
        if (!ocr.glmLayout.enabled) {
          throw new Error('GLM Layout engine is disabled (set ocr.glmLayout.enabled=true)');
        }
        return ocr.glmLayout;
      case 'http':
        return ocr.http;
    }
  }

  private resolveLocator(
    raw: RemoteOcrBlock,
    unitIndex: number,
    unitInfo?: DocumentUnitInfo,
  ): SourceLocator {
    if (raw.locator) {
      if (raw.locator.kind === 'bbox') {
        return {
          kind: 'bbox',
          page: raw.locator.page,
          bbox: this.normalizeBBox(raw.locator.bbox, unitInfo),
        };
      }
      return raw.locator;
    }

    return {
      kind: 'bbox',
      page: raw.page ?? unitIndex,
      bbox: this.normalizeBBox(raw.bbox ?? [0, 0, 1, 1], unitInfo),
    };
  }

  private normalizeBBox(
    raw: [number, number, number, number],
    unitInfo?: DocumentUnitInfo,
  ): NormalizedBBox {
    const isAlreadyNormalized = raw.every((v) => v >= 0 && v <= 1);
    if (
      isAlreadyNormalized ||
      !unitInfo?.width ||
      !unitInfo.height ||
      unitInfo.width <= 0 ||
      unitInfo.height <= 0
    ) {
      return [clamp01(raw[0]), clamp01(raw[1]), clamp01(raw[2]), clamp01(raw[3])];
    }

    return [
      clamp01(raw[0] / unitInfo.width),
      clamp01(raw[1] / unitInfo.height),
      clamp01(raw[2] / unitInfo.width),
      clamp01(raw[3] / unitInfo.height),
    ];
  }
}
