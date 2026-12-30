import { Injectable, Optional } from '@nestjs/common';
import { AppLogger, LogContextService, type LoggerApi } from '@nova-cbb/logger';
import {
  MessageServiceClient,
  type MessageReceipt,
  type ServiceRequestContext,
} from '@nova-cbb/service-clients';

export interface ExtractionSyncPayload {
  documentId: string;
  summary?: string;
  fieldCount: number;
  recipientId?: string;
}

export interface ExtractionSyncReceipt {
  documentId: string;
  synced: boolean;
  messageReceipt?: MessageReceipt;
}

export interface BusinessDocumentContext {
  documentId: string;
  templateName: string;
  suggestedFields: Array<{ key: string; label: string; description: string }>;
}

/**
 * 纯业务模块服务：封装下游业务接口与平台服务调用，不依赖 LangChain 或 MCP。
 */
@Injectable()
export class BusinessService {
  private readonly logger: LoggerApi;

  constructor(
    private readonly messages: MessageServiceClient,
    logger: AppLogger,
    @Optional() private readonly logContext?: LogContextService,
  ) {
    this.logger = logger.forContext(BusinessService.name);
  }

  /**
   * 示例业务上下文查询接口：后续可替换为真实业务系统 Feign Client 调用。
   */
  async queryDocumentContext(documentId: string): Promise<BusinessDocumentContext> {
    this.logger.debug('querying business document context', { documentId });
    return {
      documentId,
      templateName: 'default-pdf-extraction',
      suggestedFields: [
        { key: 'title', label: '文档标题', description: 'PDF 首页或主标题' },
        { key: 'partyA', label: '甲方/发布方', description: '合同甲方或文档发布主体' },
        { key: 'amount', label: '核心金额', description: '文档中的关键金额或总价' },
        { key: 'date', label: '签署/发布日期', description: '文档签署日期或生效日期' },
      ],
    };
  }

  /**
   * 将智能体提取结果同步至下游业务或消息服务。
   */
  async syncExtractionResult(
    payload: ExtractionSyncPayload,
    context?: ServiceRequestContext,
  ): Promise<ExtractionSyncReceipt> {
    const rawRequestId = this.logContext?.current.requestId;
    const resolvedContext: ServiceRequestContext = context ?? {
      requestId: typeof rawRequestId === 'string' ? rawRequestId : undefined,
    };
    this.logger.info('syncing pdf extraction result to business layer', {
      documentId: payload.documentId,
      fieldCount: payload.fieldCount,
      requestId: resolvedContext.requestId,
    });

    if (payload.recipientId) {
      const receipt = await this.messages.send(
        {
          recipientId: payload.recipientId,
          templateCode: 'pdf_extraction_completed',
          variables: {
            documentId: payload.documentId,
            fieldCount: String(payload.fieldCount),
            summary: payload.summary ?? '',
          },
        },
        resolvedContext,
      );
      return { documentId: payload.documentId, synced: true, messageReceipt: receipt };
    }

    return { documentId: payload.documentId, synced: false };
  }
}
