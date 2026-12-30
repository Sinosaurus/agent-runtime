import { Injectable } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { ServiceHttpClient, type ServiceRequestContext } from './service-http.client';

export interface AuditEvent {
  actorId: string;
  action: string;
  resource: string;
  resourceId?: string;
  result: 'success' | 'failure';
  durationMs: number;
  requestId?: string;
}

@Injectable()
export class AuditServiceClient {
  private readonly logger: LoggerApi;

  constructor(
    private readonly config: AppConfigService,
    private readonly http: ServiceHttpClient,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(AuditServiceClient.name);
  }

  async record(event: AuditEvent, context: ServiceRequestContext = {}): Promise<void> {
    const config = this.config.current.audit;
    if (!config.enabled) return;

    try {
      await this.http.request<void>({
        service: 'audit-service',
        baseUrl: config.baseUrl,
        path: config.eventsPath,
        timeoutMs: config.timeoutMs,
        method: 'POST',
        body: event,
        // Compliance events use workload authentication at the infrastructure boundary. Never
        // delegate the end-user bearer token to the audit service.
        context: {
          actorId: event.actorId,
          requestId: event.requestId ?? context.requestId,
          traceparent: context.traceparent,
          tracestate: context.tracestate,
        },
      });
    } catch (error) {
      // Audit transport failure must not change the business response. Alerting can key off this event.
      this.logger.error(error, 'audit event delivery failed', {
        action: event.action,
        resource: event.resource,
        requestId: event.requestId,
      });
    }
  }
}
