import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import { ServiceHttpClient, type ServiceRequestContext } from './service-http.client';

export interface SendMessageCommand {
  recipientId: string;
  templateCode: string;
  variables?: Readonly<Record<string, string>>;
}

export interface MessageReceipt {
  messageId: string;
  acceptedAt: string;
}

@Injectable()
export class MessageServiceClient {
  constructor(
    private readonly config: AppConfigService,
    private readonly http: ServiceHttpClient,
  ) {}

  send(command: SendMessageCommand, context: ServiceRequestContext = {}): Promise<MessageReceipt> {
    const config = this.config.current.message;
    if (!config.enabled) throw new ServiceUnavailableException('Message service is disabled');

    return this.http.request<MessageReceipt>({
      service: 'message-service',
      baseUrl: config.baseUrl,
      path: config.sendPath,
      timeoutMs: config.timeoutMs,
      method: 'POST',
      body: command,
      context,
      validateResponse: (payload) =>
        typeof payload === 'object' &&
        payload !== null &&
        typeof (payload as Partial<MessageReceipt>).messageId === 'string' &&
        typeof (payload as Partial<MessageReceipt>).acceptedAt === 'string',
    });
  }
}
