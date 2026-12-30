import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { LogContextService, type LogFields } from '@nova-cbb/logger';
import { Observable, type Subscription } from 'rxjs';
import type { AuthenticatedUser } from '../auth/current-user';

function firstHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function traceId(traceparent: string | undefined): string | undefined {
  const match = traceparent?.match(/^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/i);
  const id = match?.[1]?.toLowerCase();
  return id && id !== '0'.repeat(32) ? id : undefined;
}

@Injectable()
export class RequestLogContextInterceptor implements NestInterceptor {
  constructor(private readonly logContext: LogContextService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      id?: string;
      user?: AuthenticatedUser;
    }>();
    const fields: Record<string, unknown> = {};
    if (request.id) fields.requestId = request.id;
    if (request.user?.id) fields.actorId = request.user.id;
    if (request.user?.tenantId) fields.tenantId = request.user.tenantId;
    if (request.user?.organizationId) fields.organizationId = request.user.organizationId;
    if (request.user?.source) fields.identitySource = request.user.source;
    const requestTraceId = traceId(firstHeader(request.headers.traceparent));
    if (requestTraceId) fields.traceId = requestTraceId;

    return this.withContext(fields, () => next.handle());
  }

  private withContext(fields: LogFields, factory: () => Observable<unknown>): Observable<unknown> {
    return new Observable((subscriber) => {
      let subscription: Subscription | undefined;
      this.logContext.run(fields, () => {
        subscription = factory().subscribe({
          next: (value) => subscriber.next(value),
          error: (error: unknown) => subscriber.error(error),
          complete: () => subscriber.complete(),
        });
      });
      return () => subscription?.unsubscribe();
    });
  }
}
