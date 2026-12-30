import type { SerializedError } from '../logger.config';

export type LogCategory = 'business' | 'audit' | 'agent' | 'http' | 'system';

export type LogSeverity = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export type LogFileFormat = 'jsonl' | 'log';

export type ExportFormat = LogFileFormat | 'csv';

export interface GeneratedLogEntry {
  id: string;
  timestamp: string;
  level: LogSeverity;
  category: LogCategory;
  service: string;
  event: string;
  message: string;
  requestId?: string;
  traceId?: string;
  actorId?: string;
  httpMethod?: string;
  httpPath?: string;
  statusCode?: number;
  durationMs?: number;
  metadata?: Readonly<Record<string, unknown>>;
  error?: SerializedError;
}

export interface GenerateLogInput {
  level?: LogSeverity;
  category?: LogCategory;
  event: string;
  message: string;
  timestamp?: Date | string;
  requestId?: string;
  traceId?: string;
  actorId?: string;
  httpMethod?: string;
  httpPath?: string;
  statusCode?: number;
  durationMs?: number;
  metadata?: Readonly<Record<string, unknown>>;
  /**
   * 发生异常时传入原始 Error 或任意抛出值，将自动提取完整 stack 与 cause 链。
   */
  error?: unknown;
}

export interface LogGeneratorOptions {
  /** 服务名，如 nova-business-service */
  service: string;
  /** 可选落盘目录；不配置则仅生成内存日志对象，不自动写文件 */
  outputDir?: string;
  /** 日志文件名前缀，默认使用 service 名称 */
  filePrefix?: string;
  /** 落盘文件格式：jsonl（机器解析推荐）或 log（文本含完整多行堆栈），默认 jsonl */
  fileFormat?: LogFileFormat;
  /** 单文件最大字节数，超过后自动滚动切分（默认 20 MB） */
  maxFileSizeBytes?: number;
  /** 日志文件保留天数，cleanupExpiredFiles 时自动清理（默认 14 天） */
  maxRetentionDays?: number;
  /** 是否自动过滤健康检查类接口日志（默认 true） */
  filterHealthChecks?: boolean;
  /** 额外需要忽略的 URL 正则规则 */
  customIgnorePaths?: readonly RegExp[];
}

export const LOG_GENERATOR_OPTIONS = Symbol('LOG_GENERATOR_OPTIONS');
