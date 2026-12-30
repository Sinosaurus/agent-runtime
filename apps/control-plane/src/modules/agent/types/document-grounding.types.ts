/**
 * 归一化坐标框：[x0, y0, x1, y1]，取值范围 [0, 1]，左上角为原点。
 * 前端 PDF.js / 图片预览渲染时直接乘以当前页显示宽高即可精准高亮。
 */
export type NormalizedBBox = [number, number, number, number];

export type DocumentFormat =
  | 'pdf'
  | 'image'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'markdown'
  | 'text'
  | 'html';

export type DocumentParserType =
  | 'pdfjs'
  | 'plain-text'
  | 'http'
  | 'mineru'
  | 'paddleocr'
  | 'glm-layout';

export type DocumentBlockType = 'text' | 'heading' | 'table_cell' | 'image';

/**
 * 多态原文定位器：支持 PDF/图片坐标框、Excel 单元格、Word 段落/表格、纯文本/Markdown 行与偏移定位。
 */
export type SourceLocator =
  | {
      kind: 'bbox';
      page: number;
      bbox: NormalizedBBox;
    }
  | {
      kind: 'spreadsheet_cell';
      sheet: string;
      row: number;
      col: number;
      cellRef: string;
    }
  | {
      kind: 'docx_paragraph';
      paragraphIndex: number;
      tableIndex?: number;
      row?: number;
      col?: number;
    }
  | {
      kind: 'text_range';
      startOffset: number;
      endOffset: number;
      startLine?: number;
      endLine?: number;
    };

export type TextSource = 'text_layer' | 'ocr' | 'vlm';

export interface DocumentBlock {
  blockId: string;
  /** 逻辑单元序号（PDF 页码 / PPT 页码 / Excel Sheet 序号，从 1 开始） */
  unitIndex: number;
  type: DocumentBlockType;
  /** 文本来源：PDF 原生文字层 / OCR / VLM（决定 IOC 置信度与是否需要二次复核） */
  textSource?: TextSource;
  /** OCR 或原生解析提取出的原始文本 */
  text: string;
  /** GLM / Qwen-VL 多模态对图片块补全的语义文本（保留原始 locator/bbox） */
  visionText?: string;
  locator: SourceLocator;
  /** 与 text 逐字符对应的归一化坐标框（用于字符级高精度高亮） */
  charRects?: NormalizedBBox[];
  /** 图片块切片 base64，用于多模态识图 */
  imageBase64?: string;
  metadata?: Record<string, unknown>;
}

export interface DocumentUnitInfo {
  index: number;
  label?: string;
  width?: number;
  height?: number;
}

export interface ParsedDocument {
  documentId: string;
  fileFormat: DocumentFormat;
  mimeType?: string;
  unitCount: number;
  units: DocumentUnitInfo[];
  blocks: DocumentBlock[];
  parser: DocumentParserType;
  parserVersion?: string;
}

export interface ExtractionFieldSpec {
  key: string;
  label: string;
  description: string;
  required?: boolean;
}

export type CitationMatchStrategy = 'exact' | 'normalized' | 'fuzzy' | 'block-fallback';

export interface GroundedCitation {
  unitIndex: number;
  blockIds: string[];
  /** 多格式通用定位器列表 */
  locators: SourceLocator[];
  /** 当定位器为 bbox 类型时自动填充，方便 PDF/图片前端直接高亮 */
  page?: number;
  bboxes?: NormalizedBBox[];
  mergedBbox?: NormalizedBBox;
  matchedText: string;
  confidence: number;
  matchStrategy: CitationMatchStrategy;
}

export interface ExtractedFieldResult {
  key: string;
  label?: string;
  value: string | null;
  /** 原文原始写法（保留 hxxp[:] / [.] 等未清洗形式） */
  rawValue?: string | null;
  /** 语义分类（如 malicious_c2 / malware_download / phishing / sample_hash / benign_reference） */
  category?: string | null;
  /** Hash 摘要类型（MD5 / SHA1 / SHA256） */
  hashType?: 'MD5' | 'SHA1' | 'SHA256' | null;
  /** 一句话上下文角色说明 */
  contextNote?: string | null;
  exactQuote: string | null;
  citations: GroundedCitation[];
}

export type LlmProviderName = 'deepseek' | 'glm' | 'gemini' | 'vllm';

export type ParseRunStatus = 'pending' | 'parsing' | 'extracting' | 'completed' | 'failed';

export interface DocumentExtractionRequest {
  documentId: string;
  fileFormat?: DocumentFormat;
  mimeType?: string;
  /** 通用文件内容 base64 编码 */
  fileBase64?: string;
  /** 或者已上传到 MinIO 的对象键 */
  minioObjectKey?: string;
  /** 可选指定本次解析使用的引擎（用于按次切换或验证对比） */
  parserType?: DocumentParserType;
  /** 多引擎对比评测时的分组标识 */
  comparisonGroupId?: string;
  /** 需要提取的关键字段定义 */
  fields: ExtractionFieldSpec[];
  /** 可选指定主推理模型提供商 */
  provider?: LlmProviderName;
  /** 是否启用 GLM 多模态识别图片块 */
  enableVision?: boolean;
  /** 提取完成后是否触发业务同步 */
  syncToBusiness?: boolean;
  recipientId?: string;
}

export interface DocumentExtractionResult {
  parseRunId: string;
  comparisonGroupId?: string;
  documentId: string;
  fileFormat: DocumentFormat;
  unitCount: number;
  parser: DocumentParserType;
  provider: LlmProviderName;
  durationMs: number;
  fields: ExtractedFieldResult[];
  summary?: string;
  businessSynced: boolean;
}

export interface DocumentCompareRequest {
  documentId: string;
  fileFormat?: DocumentFormat;
  mimeType?: string;
  fileBase64?: string;
  minioObjectKey?: string;
  /** 待并排对比评测的解析引擎列表，例如 ['pdfjs', 'mineru', 'paddleocr'] */
  parsers: DocumentParserType[];
  fields: ExtractionFieldSpec[];
  provider?: LlmProviderName;
  enableVision?: boolean;
}

export interface DocumentCompareRunSummary {
  parseRunId?: string;
  parser: DocumentParserType;
  status: 'completed' | 'failed';
  durationMs: number;
  unitCount?: number;
  blockCount?: number;
  tableBlockCount?: number;
  imageBlockCount?: number;
  averageConfidence?: number;
  fields?: ExtractedFieldResult[];
  summary?: string;
  error?: string;
}

export interface DocumentCompareResult {
  comparisonGroupId: string;
  documentId: string;
  fileFormat: DocumentFormat;
  runs: DocumentCompareRunSummary[];
}

export interface DocumentLocateRequest {
  /** 若提供 parseRunId，直接基于该次解析落库的 blocks 反推，无需重复上传与解析 */
  parseRunId?: string;
  documentId?: string;
  fileFormat?: DocumentFormat;
  fileBase64?: string;
  minioObjectKey?: string;
  parserType?: DocumentParserType;
  queries: string[];
}

export interface DocumentLocateItem {
  query: string;
  citations: GroundedCitation[];
}

export interface DocumentLocateResult {
  parseRunId?: string;
  documentId: string;
  fileFormat: DocumentFormat;
  unitCount: number;
  parser: DocumentParserType;
  results: DocumentLocateItem[];
}
