import type {
  DocumentFormat,
  DocumentParserType,
  LlmProviderName,
  NormalizedBBox,
  SourceLocator,
  TextSource,
} from '../types/document-grounding.types';

export type IocType =
  | 'ipv4'
  | 'ipv6'
  | 'domain'
  | 'url'
  | 'md5'
  | 'sha1'
  | 'sha256'
  | 'sha512'
  | 'eth_address';

export type IocStatus = 'verified' | 'needs_review' | 'filtered';

export type IocVerdict =
  | 'malicious'
  | 'suspicious'
  | 'benign'
  | 'victim'
  | 'example'
  | 'reference'
  | 'unknown';

export type IocRole =
  | 'c2'
  | 'download'
  | 'phishing'
  | 'exfil'
  | 'sample_hash'
  | 'dropped_file'
  | 'scanner'
  | 'url_host'
  | 'email_domain'
  | 'infrastructure'
  | 'other';

export type IocFilterTag =
  | 'version_string'
  | 'likely_filename'
  | 'package_name'
  | 'code_identifier'
  | 'allowlisted'
  | 'masked'
  | 'private_ip'
  | 'reserved_ip'
  | 'example_domain'
  | 'hash_degenerate'
  | 'cert_thumbprint';

export interface IocOccurrence {
  anchorId: string;
  page?: number;
  unitIndex: number;
  /** 在锚点原文中的起止字符下标（左闭右开） */
  charStart: number;
  charEnd: number;
  /** 字符级高精度高亮框列表（跨行拼接时有多个框） */
  bboxes?: NormalizedBBox[];
  mergedBbox?: NormalizedBBox;
  locators: SourceLocator[];
  /** 原文中的原始写法（保留 hxxp[:] / [.] 等未还原形式） */
  raw: string;
  source: TextSource;
  joined: boolean;
  defanged: boolean;
  /** 所在块及前后相邻块的局部上下文，供 E7 语境判定使用 */
  localContext?: string;
}

export interface IocContextJudgment {
  verdict: IocVerdict;
  role: IocRole;
  malwareFamily?: string | null;
  threatActor?: string | null;
  reason: string;
}

export interface IocEntity {
  id: string;
  type: IocType;
  value: string;
  status: IocStatus;
  confidence: number;
  defanged: boolean;
  port?: number;
  cidr?: number;
  tags: IocFilterTag[];
  context?: IocContextJudgment;
  occurrences: IocOccurrence[];
}

export interface IocExtractionSummary {
  total: number;
  verified: number;
  needsReview: number;
  filtered: number;
  byType: Partial<Record<IocType, number>>;
}

export interface IocExtractionRequest {
  documentId: string;
  fileFormat?: DocumentFormat;
  mimeType?: string;
  fileBase64?: string;
  minioObjectKey?: string;
  /** 若提供历史 parseRunId，直接复用已落库的块索引重新跑 IOC 规则/语境（不重跑 OCR） */
  parseRunId?: string;
  parserType?: DocumentParserType;
  /** 是否调用大模型做 E7 批量语境判定（默认 true，无可用 API Key 时自动跳过） */
  enableContextJudge?: boolean;
  /** 是否包含完整 URL 作为独立输出类型（默认 true） */
  includeUrls?: boolean;
  /** 自定义良性白名单域名列表 */
  allowlistDomains?: string[];
  provider?: LlmProviderName;
}

export interface IocExtractionResult {
  parseRunId: string;
  documentId: string;
  fileFormat: DocumentFormat;
  unitCount: number;
  parser: DocumentParserType;
  contextJudgeUsed: boolean;
  durationMs: number;
  summary: IocExtractionSummary;
  iocs: IocEntity[];
  filtered: IocEntity[];
}
