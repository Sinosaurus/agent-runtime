import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isHealthCheckUrl, serializeErrorWithStack } from '../logger.config';
import { RotatingLogFileWriter } from './file-writer';
import { formatLogBatch, formatLogEntry } from './log-formatter';
import {
  LOG_GENERATOR_OPTIONS,
  type ExportFormat,
  type GeneratedLogEntry,
  type GenerateLogInput,
  type LogFileFormat,
  type LogGeneratorOptions,
} from './types';

/**
 * 业务 / 审计 / Agent 结构化日志生成与文件落盘服务。
 *
 * 核心能力：
 * 1. 自动过滤健康检查类接口日志（`/health`、`/live`、`/ready`、`/healthz`、`/ping`、`/metrics` 等）；
 * 2. 遇到异常时自动采集完整错误堆栈（含嵌套 `cause` 链及非 Error 抛出值）；
 * 3. 可选按天 + 按大小自动轮转落盘（`.jsonl` / `.log`）及过期清理；
 * 4. 支持批量生成并导出为 `.jsonl` / `.log` / `.csv` 文件。
 */
@Injectable()
export class LogGeneratorService {
  private readonly fileFormat: LogFileFormat;
  private readonly filterHealthChecks: boolean;
  private readonly customIgnorePaths: readonly RegExp[];
  private readonly writer?: RotatingLogFileWriter;

  constructor(@Inject(LOG_GENERATOR_OPTIONS) private readonly options: LogGeneratorOptions) {
    this.fileFormat = options.fileFormat ?? 'jsonl';
    this.filterHealthChecks = options.filterHealthChecks ?? true;
    this.customIgnorePaths = options.customIgnorePaths ?? [];

    if (options.outputDir) {
      this.writer = new RotatingLogFileWriter({
        outputDir: options.outputDir,
        filePrefix: options.filePrefix ?? options.service,
        format: this.fileFormat,
        maxFileSizeBytes: options.maxFileSizeBytes,
        maxRetentionDays: options.maxRetentionDays,
      });
    }
  }

  /**
   * 判断该条日志是否应被过滤（如健康检查 / 探针类接口或自定义忽略路径）。
   */
  shouldIgnore(input: Pick<GenerateLogInput, 'httpPath'>): boolean {
    const path = input.httpPath;
    if (!path) return false;
    if (this.filterHealthChecks && isHealthCheckUrl(path)) {
      return true;
    }
    return this.customIgnorePaths.some((pattern) => pattern.test(path));
  }

  /**
   * 仅构造结构化日志对象（不写盘）。若传入 `error`，自动补全完整堆栈且默认级别升级为 `error`。
   */
  createEntry(input: GenerateLogInput): GeneratedLogEntry {
    const timestamp =
      input.timestamp instanceof Date
        ? input.timestamp.toISOString()
        : (input.timestamp ?? new Date().toISOString());

    const hasError = input.error !== undefined;
    const entry: GeneratedLogEntry = {
      id: randomUUID(),
      timestamp,
      level: input.level ?? (hasError ? 'error' : 'info'),
      category: input.category ?? 'business',
      service: this.options.service,
      event: input.event,
      message: input.message,
    };

    if (input.requestId !== undefined) entry.requestId = input.requestId;
    if (input.traceId !== undefined) entry.traceId = input.traceId;
    if (input.actorId !== undefined) entry.actorId = input.actorId;
    if (input.httpMethod !== undefined) entry.httpMethod = input.httpMethod;
    if (input.httpPath !== undefined) entry.httpPath = input.httpPath;
    if (input.statusCode !== undefined) entry.statusCode = input.statusCode;
    if (input.durationMs !== undefined) entry.durationMs = input.durationMs;
    if (input.metadata !== undefined) entry.metadata = input.metadata;
    if (hasError) entry.error = serializeErrorWithStack(input.error);

    return entry;
  }

  /**
   * 生成单条日志；若命中健康检查过滤规则返回 `null`，否则按配置落盘并返回日志对象。
   */
  async emit(input: GenerateLogInput): Promise<GeneratedLogEntry | null> {
    if (this.shouldIgnore(input)) {
      return null;
    }
    const entry = this.createEntry(input);
    if (this.writer) {
      const line = formatLogEntry(entry, this.fileFormat);
      await this.writer.appendLines([line], new Date(entry.timestamp));
    }
    return entry;
  }

  /**
   * 批量生成日志（自动剔除健康检查类接口记录），按配置落盘并返回实际生成的日志列表。
   */
  async emitBatch(inputs: readonly GenerateLogInput[]): Promise<GeneratedLogEntry[]> {
    const entries = inputs
      .filter((input) => !this.shouldIgnore(input))
      .map((input) => this.createEntry(input));

    if (entries.length > 0 && this.writer) {
      const lines = entries.map((entry) => formatLogEntry(entry, this.fileFormat));
      await this.writer.appendLines(lines);
    }
    return entries;
  }

  /**
   * 将一批已生成的日志导出到指定文件（支持 `jsonl` / `log` / `csv`）。
   */
  async exportToFile(
    entries: readonly GeneratedLogEntry[],
    filePath: string,
    format: ExportFormat = 'jsonl',
  ): Promise<string> {
    await mkdir(dirname(filePath), { recursive: true });
    const content = formatLogBatch(entries, format);
    await writeFile(filePath, content, 'utf8');
    return filePath;
  }

  /**
   * 清理超过 `maxRetentionDays` 的历史滚动日志文件。
   */
  async cleanupExpiredFiles(now?: Date): Promise<string[]> {
    if (!this.writer) return [];
    return this.writer.cleanupExpiredFiles(now);
  }
}
