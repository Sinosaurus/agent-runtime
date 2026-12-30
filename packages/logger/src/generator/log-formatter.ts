import type { SerializedError } from '../logger.config';
import type { ExportFormat, GeneratedLogEntry } from './types';

export const CSV_HEADERS = [
  'id',
  'timestamp',
  'level',
  'category',
  'service',
  'event',
  'message',
  'requestId',
  'traceId',
  'actorId',
  'httpMethod',
  'httpPath',
  'statusCode',
  'durationMs',
  'errorType',
  'errorMessage',
  'errorStack',
  'metadata',
] as const;

function escapeCsvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function formatErrorText(error: SerializedError, indent = '  '): string {
  const lines: string[] = [];
  const metaParts: string[] = [];
  if (error.code !== undefined) metaParts.push(`code=${String(error.code)}`);
  if (error.statusCode !== undefined) metaParts.push(`statusCode=${error.statusCode}`);
  const suffix = metaParts.length > 0 ? ` (${metaParts.join(', ')})` : '';
  lines.push(`${indent}${error.type}: ${error.message}${suffix}`);

  for (const stackLine of error.stack.split('\n')) {
    const trimmed = stackLine.trim();
    if (trimmed.length > 0) {
      lines.push(`${indent}  ${trimmed}`);
    }
  }

  if (error.cause) {
    lines.push(`${indent}Caused by:`);
    lines.push(formatErrorText(error.cause, `${indent}  `));
  }
  return lines.join('\n');
}

export function formatLogEntry(entry: GeneratedLogEntry, format: ExportFormat): string {
  if (format === 'jsonl') {
    return JSON.stringify(entry);
  }

  if (format === 'csv') {
    const cells: unknown[] = [
      entry.id,
      entry.timestamp,
      entry.level,
      entry.category,
      entry.service,
      entry.event,
      entry.message,
      entry.requestId,
      entry.traceId,
      entry.actorId,
      entry.httpMethod,
      entry.httpPath,
      entry.statusCode,
      entry.durationMs,
      entry.error?.type,
      entry.error?.message,
      entry.error?.stack,
      entry.metadata ? JSON.stringify(entry.metadata) : undefined,
    ];
    return cells.map((cell) => escapeCsvCell(cell)).join(',');
  }

  // Human-readable .log format with complete stack traces on errors
  const parts = [
    `[${entry.timestamp}]`,
    `[${entry.level.toUpperCase()}]`,
    `[${entry.category}]`,
    `[${entry.service}]`,
    entry.event,
    '-',
    entry.message,
  ];
  const extras: string[] = [];
  if (entry.requestId) extras.push(`requestId=${entry.requestId}`);
  if (entry.traceId) extras.push(`traceId=${entry.traceId}`);
  if (entry.actorId) extras.push(`actorId=${entry.actorId}`);
  if (entry.httpMethod || entry.httpPath) {
    extras.push(`http=${[entry.httpMethod, entry.httpPath].filter(Boolean).join(' ')}`);
  }
  if (entry.statusCode !== undefined) extras.push(`status=${entry.statusCode}`);
  if (entry.durationMs !== undefined) extras.push(`durationMs=${entry.durationMs}`);
  if (entry.metadata && Object.keys(entry.metadata).length > 0) {
    extras.push(`meta=${JSON.stringify(entry.metadata)}`);
  }

  const head = extras.length > 0 ? `${parts.join(' ')} | ${extras.join(' ')}` : parts.join(' ');
  if (!entry.error) return head;
  return `${head}\n${formatErrorText(entry.error)}`;
}

export function formatLogBatch(
  entries: readonly GeneratedLogEntry[],
  format: ExportFormat,
): string {
  if (format === 'csv') {
    const header = CSV_HEADERS.join(',');
    if (entries.length === 0) return `${header}\n`;
    return `${header}\n${entries.map((e) => formatLogEntry(e, 'csv')).join('\n')}\n`;
  }
  if (entries.length === 0) return '';
  return `${entries.map((e) => formatLogEntry(e, format)).join('\n')}\n`;
}
