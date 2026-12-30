import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { isHealthCheckUrl } from '@nova-cbb/logger';
import { catchError, Observable, tap, throwError } from 'rxjs';
import { AuditServiceClient } from '@nova-cbb/service-clients';
import type { AuthenticatedUser } from '../auth/current-user';

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditServiceClient) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const startedAt = Date.now();
    const request = context.switchToHttp().getRequest<{
      method: string;
      url?: string;
      headers: Record<string, string | string[] | undefined>;
      route?: { path?: string };
      params?: { id?: string };
      user?: AuthenticatedUser;
      id?: string;
    }>();
    if (isHealthCheckUrl(request.url ?? request.route?.path)) return next.handle();
    const header = (name: string): string | undefined => {
      const value = request.headers[name];
      return typeof value === 'string' ? value : undefined;
    };
    const emit = (result: 'success' | 'failure') => {
      void this.audit.record(
        {
          actorId: request.user?.id ?? 'anonymous',
          action: request.method,
          resource: request.route?.path ?? 'unknown',
          resourceId: request.params?.id,
          requestId: request.id,
          result,
          durationMs: Date.now() - startedAt,
        },
        {
          requestId: request.id,
          traceparent: header('traceparent'),
          tracestate: header('tracestate'),
        },
      );
    };

    return next.handle().pipe(
      tap(() => emit('success')),
      catchError((error: unknown) => {
        emit('failure');
        return throwError(() => error);
      }),
    );
  }
}
