import { z } from 'zod';

/** 调用方与提供方共享的稳定运行时契约；严禁从这里导出持久化 Entity 或框架依赖。 */

export const DocumentFormatSchema = z.enum([
  'pdf',
  'image',
  'docx',
  'xlsx',
  'pptx',
  'markdown',
  'text',
  'html',
]);

export const ParserTypeSchema = z.enum([
  'pdfjs',
  'plain-text',
  'http',
  'mineru',
  'paddleocr',
  'glm-layout',
]);

export const LlmProviderSchema = z.enum(['deepseek', 'glm', 'gemini', 'vllm']);

export const IocTypeSchema = z.enum([
  'ipv4',
  'ipv6',
  'domain',
  'url',
  'md5',
  'sha1',
  'sha256',
  'sha512',
]);

export const MqMessageEnvelopeSchema = z
  .object({
    messageId: z.string().min(1).max(128),
    eventType: z.string().min(1).max(128),
    sourceService: z.string().min(1).max(128),
    traceId: z.string().max(128).optional(),
    timestamp: z.iso.datetime(),
    schemaVersion: z.string().min(1).max(32),
    payload: z.unknown(),
  })
  .strict();

export type DocumentFormatContract = z.infer<typeof DocumentFormatSchema>;
export type ParserTypeContract = z.infer<typeof ParserTypeSchema>;
export type LlmProviderContract = z.infer<typeof LlmProviderSchema>;
export type IocTypeContract = z.infer<typeof IocTypeSchema>;
export type MqMessageEnvelopeContract = z.infer<typeof MqMessageEnvelopeSchema>;
