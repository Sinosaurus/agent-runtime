import { Injectable } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AppConfigService } from '@nova-cbb/config';
import { z } from 'zod';
import { AgentService } from '../agent/agent.service';
import { BusinessService } from '../business/business.service';

const DocumentFormatEnum = z.enum([
  'pdf',
  'image',
  'docx',
  'xlsx',
  'pptx',
  'markdown',
  'text',
  'html',
]);

const ParserTypeEnum = z.enum(['pdfjs', 'plain-text', 'http', 'mineru', 'paddleocr', 'glm-layout']);

const FieldSpecSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1),
  required: z.boolean().optional(),
});

/**
 * 构建对外暴露的 MCP Server 实例，将多格式文档智能体（解析提取、多 OCR 对比、按次定位查询）
 * 与业务查询能力注册为 MCP Tools。
 */
@Injectable()
export class McpServerFactory {
  constructor(
    private readonly appConfig: AppConfigService,
    private readonly agentService: AgentService,
    private readonly businessService: BusinessService,
  ) {}

  createServer(): McpServer {
    const mcp = this.appConfig.current.mcp;
    const server = new McpServer({
      name: mcp.serverName,
      version: mcp.serverVersion,
    });

    server.registerTool(
      'document_extract_iocs',
      {
        title: '规则为主、大模型辅助的 IOC（IP/域名/URL/Hash）抽取与字符级定位',
        description:
          '从 PDF 或多格式文档中抽取 IPv4/IPv6、域名、URL、MD5/SHA1/SHA256/SHA512，自动还原 hxxp[:]/[.] 去污写法、拼接跨行 Hash/URL、标注误报标签，并输出字符级高精度 bbox 与可选大模型语境判定。支持传 parseRunId 免重跑 OCR。',
        inputSchema: {
          documentId: z.string().min(1).describe('文档唯一标识'),
          parseRunId: z.string().uuid().optional().describe('复用历史 parseRunId 重跑规则'),
          fileFormat: DocumentFormatEnum.optional().describe('文件格式，默认 pdf'),
          fileBase64: z.string().optional().describe('文件内容的 base64 编码'),
          minioObjectKey: z.string().optional().describe('MinIO 中已上传的对象键'),
          parserType: ParserTypeEnum.optional().describe('可选指定解析/OCR 引擎'),
          enableContextJudge: z.boolean().optional().describe('是否启用 E7 大模型批量语境判定'),
          includeUrls: z.boolean().optional().describe('是否同时输出完整 URL 类型'),
          allowlistDomains: z.array(z.string()).optional().describe('自定义良性白名单域名'),
          provider: z.enum(['deepseek', 'glm', 'gemini', 'vllm']).optional(),
        },
      },
      async (args) => {
        const result = await this.agentService.extractIocs(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.registerTool(
      'document_extract_with_locator',
      {
        title: '多格式文档关键内容提取与原文定位',
        description:
          '解析 PDF/图片/Office/文本等文档，提取关键字段并反推原文定位（PDF/图片返回归一化 bbox，Excel 返回单元格，文本返回行偏移），结果按 parseRunId 持久化。',
        inputSchema: {
          documentId: z.string().min(1).describe('文档唯一标识'),
          fileFormat: DocumentFormatEnum.optional().describe('文件格式，默认 pdf'),
          fileBase64: z.string().optional().describe('文件内容的 base64 编码'),
          minioObjectKey: z.string().optional().describe('MinIO 中已上传的对象键'),
          parserType: ParserTypeEnum.optional().describe('可选指定解析/OCR 引擎'),
          fields: z.array(FieldSpecSchema).min(1).describe('需要提取的关键字段列表'),
          provider: z
            .enum(['deepseek', 'glm', 'gemini', 'vllm'])
            .optional()
            .describe('指定主推理模型提供商'),
          enableVision: z.boolean().optional().describe('是否启用 GLM 多模态识别图片块'),
          syncToBusiness: z.boolean().optional().describe('是否将提取结果同步到业务层'),
        },
      },
      async (args) => {
        const result = await this.agentService.extractDocument(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.registerTool(
      'document_compare_parsers',
      {
        title: '多 OCR 引擎并排验证对比',
        description:
          '对同一份文档并发调用多个解析/OCR 引擎（如 pdfjs、mineru、paddleocr、glm-layout），分别持久化并返回耗时、块数、表格/图片数与平均置信度对比结果。',
        inputSchema: {
          documentId: z.string().min(1).describe('文档唯一标识'),
          fileFormat: DocumentFormatEnum.optional().describe('文件格式，默认 pdf'),
          fileBase64: z.string().optional().describe('文件内容的 base64 编码'),
          minioObjectKey: z.string().optional().describe('MinIO 中已上传的对象键'),
          parsers: z.array(ParserTypeEnum).min(1).describe('待对比的解析引擎列表'),
          fields: z.array(FieldSpecSchema).min(1).describe('用于评测提取准确率的字段列表'),
          provider: z.enum(['deepseek', 'glm', 'gemini', 'vllm']).optional(),
          enableVision: z.boolean().optional(),
        },
      },
      async (args) => {
        const result = await this.agentService.compareParsers(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.registerTool(
      'document_locate_content',
      {
        title: '文档关键内容反推原文位置',
        description:
          '根据关键文本反推原文位置。推荐直接传 parseRunId 复用持久化索引秒级定位，也支持上传文件现场解析。',
        inputSchema: {
          parseRunId: z.string().uuid().optional().describe('历史解析任务 ID（优先使用）'),
          documentId: z
            .string()
            .min(1)
            .optional()
            .describe('文档唯一标识（未传 parseRunId 时必填）'),
          fileFormat: DocumentFormatEnum.optional().describe('文件格式，默认 pdf'),
          fileBase64: z.string().optional().describe('文件内容的 base64 编码'),
          minioObjectKey: z.string().optional().describe('MinIO 对象键'),
          parserType: ParserTypeEnum.optional(),
          queries: z.array(z.string().min(1)).min(1).describe('待反推定位的关键文本列表'),
        },
      },
      async (args) => {
        const result = await this.agentService.locateInDocument(args);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.registerTool(
      'document_get_parse_run',
      {
        title: '查询单次解析持久化结果',
        description: '按 parseRunId 获取该次解析绑定的元信息、提取字段和原文定位引用。',
        inputSchema: {
          parseRunId: z.string().uuid().describe('单次解析任务 ID'),
        },
      },
      async ({ parseRunId }) => {
        const detail = await this.agentService.getParseRun(parseRunId);
        return {
          content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }],
        };
      },
    );

    server.registerTool(
      'business_query_document_context',
      {
        title: '查询文档业务上下文与建议提取字段',
        description: '调用业务模块查询指定文档对应的业务上下文和推荐提取字段模板。',
        inputSchema: {
          documentId: z.string().min(1).describe('文档唯一标识'),
        },
      },
      async ({ documentId }) => {
        const context = await this.businessService.queryDocumentContext(documentId);
        return {
          content: [{ type: 'text', text: JSON.stringify(context, null, 2) }],
        };
      },
    );

    return server;
  }
}
