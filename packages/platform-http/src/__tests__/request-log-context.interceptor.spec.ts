import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { LogContextService } from '@nova-cbb/logger';
import { defer, lastValueFrom, of } from 'rxjs';
import { RequestLogContextInterceptor } from '../common/http/request-log-context.interceptor';

function executionContext(request: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('RequestLogContextInterceptor', () => {
  it('propagates trusted request, actor and W3C trace fields across awaited work', async () => {
    const context = new LogContextService();
    const observed: unknown[] = [];
    const interceptor = new RequestLogContextInterceptor(context);
    const trace = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const next: CallHandler = {
      handle: () =>
        defer(async () => {
          await Promise.resolve();
          observed.push(context.current);
          return 'ok';
        }),
    };

    await expect(
      lastValueFrom(
        interceptor.intercept(
          executionContext({
            id: 'request-1',
            headers: { traceparent: trace },
            user: {
              id: 'user-1',
              roles: [],
              tenantId: 'tenant-1',
              organizationId: 'org-1',
              actorType: 'user',
              source: 'gateway',
            },
          }),
          next,
        ),
      ),
    ).resolves.toBe('ok');

    expect(observed).toEqual([
      {
        requestId: 'request-1',
        actorId: 'user-1',
        tenantId: 'tenant-1',
        organizationId: 'org-1',
        identitySource: 'gateway',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      },
    ]);
    expect(context.current).toEqual({});
  });

  it('ignores malformed or all-zero trace identifiers and handles anonymous public requests', async () => {
    const context = new LogContextService();
    const observed: unknown[] = [];
    const interceptor = new RequestLogContextInterceptor(context);

    await lastValueFrom(
      interceptor.intercept(
        executionContext({
          headers: { traceparent: '00-00000000000000000000000000000000-00f067aa0ba902b7-01' },
        }),
        {
          handle: () =>
            defer(() => {
              observed.push(context.current);
              return of('ok');
            }),
        },
      ),
    );

    expect(observed).toEqual([{}]);
  });
});
