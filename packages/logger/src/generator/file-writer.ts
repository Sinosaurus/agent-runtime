import { appendFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { LogFileFormat } from './types';

const DEFAULT_MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB
const DEFAULT_MAX_RETENTION_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface RotatingFileWriterOptions {
  outputDir: string;
  filePrefix: string;
  format: LogFileFormat;
  maxFileSizeBytes?: number;
  maxRetentionDays?: number;
}

/**
 * 按天 + 按文件大小自动滚动切分的本地日志文件写入器。
 *
 * 文件命名规范：
 * - 主文件：`<prefix>-YYYY-MM-DD.<jsonl|log>`
 * - 超过 `maxFileSizeBytes` 后自动滚动：`<prefix>-YYYY-MM-DD.1.<jsonl|log>`、`.2`...
 */
export class RotatingLogFileWriter {
  private readonly maxFileSizeBytes: number;
  private readonly maxRetentionDays: number;
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: RotatingFileWriterOptions) {
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
    this.maxRetentionDays = options.maxRetentionDays ?? DEFAULT_MAX_RETENTION_DAYS;
  }

  async appendLines(lines: readonly string[], now: Date = new Date()): Promise<string> {
    if (lines.length === 0) {
      return this.resolveTargetPath(now, 0);
    }

    const nextWrite = this.writeChain.then(async () => {
      await mkdir(this.options.outputDir, { recursive: true });
      const payload = `${lines.join('\n')}\n`;
      const incomingBytes = Buffer.byteLength(payload, 'utf8');
      const targetPath = await this.resolveTargetPath(now, incomingBytes);
      await appendFile(targetPath, payload, 'utf8');
      return targetPath;
    });

    // 无论成功或失败都不阻塞后续写入队列
    this.writeChain = nextWrite.catch(() => undefined);
    return nextWrite;
  }

  /**
   * 清理超过保留天数的历史日志文件，返回删除的文件名列表。
   */
  async cleanupExpiredFiles(now: Date = new Date()): Promise<string[]> {
    const cutoffMs = now.getTime() - this.maxRetentionDays * MS_PER_DAY;
    let entries: string[];
    try {
      entries = await readdir(this.options.outputDir);
    } catch {
      return [];
    }

    const prefix = `${this.options.filePrefix}-`;
    const suffix = `.${this.options.format}`;
    const candidates = entries.filter((name) => name.startsWith(prefix) && name.endsWith(suffix));

    const results = await Promise.all(
      candidates.map(async (name) => {
        const fullPath = join(this.options.outputDir, name);
        try {
          const info = await stat(fullPath);
          if (info.mtimeMs < cutoffMs) {
            await unlink(fullPath);
            return name;
          }
        } catch {
          // Ignore races if file was already removed.
        }
        return null;
      }),
    );

    return results.filter((name): name is string => name !== null);
  }

  private async resolveTargetPath(now: Date, incomingBytes: number): Promise<string> {
    const datePart = now.toISOString().slice(0, 10);
    const baseName = `${this.options.filePrefix}-${datePart}`;
    const ext = this.options.format;

    let index = 0;
    for (;;) {
      const fileName = index === 0 ? `${baseName}.${ext}` : `${baseName}.${index}.${ext}`;
      const fullPath = join(this.options.outputDir, fileName);
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential probe for active rotation index
      const size = await this.getFileSize(fullPath);
      if (size === 0 || size + incomingBytes <= this.maxFileSizeBytes) {
        return fullPath;
      }
      index += 1;
    }
  }

  private async getFileSize(filePath: string): Promise<number> {
    try {
      const info = await stat(filePath);
      return info.size;
    } catch {
      return 0;
    }
  }
}
