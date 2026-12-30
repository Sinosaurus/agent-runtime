import type { ExecutionContext } from '@nestjs/common';
import type { AuditServiceClient } from '@nova-cbb/service-clients';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AuditInterceptor } from '../common/audit/audit.interceptor';

describe('AuditInterceptor', () => {
  it('delivers the audit event to the audit microservice client', async () => {
    const audit = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditServiceClient;
    const interceptor = new AuditInterceptor(audit);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          headers: {
            authorization: 'Bearer token',
            traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
            tracestate: 'vendor=value',
          },
          route: { path: '/todos' },
          params: {},
          user: { id: 'user-1' },
          id: 'request-1',
        }),
      }),
    } as unknown as ExecutionContext;

    await lastValueFrom(interceptor.intercept(context, { handle: () => of({ id: 'todo-1' }) }));

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'user-1',
        action: 'POST',
        resource: '/todos',
        requestId: 'request-1',
        result: 'success',
      }),
      {
        requestId: 'request-1',
        traceparent: expect.stringContaining('4bf92f3577b34da6a3ce929d0e0e4736'),
        tracestate: 'vendor=value',
      },
    );
    expect(JSON.stringify((audit.record as jest.Mock).mock.calls)).not.toContain('Bearer token');
  });

  it('records failed handlers and preserves the original business error', async () => {
    const audit = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditServiceClient;
    const interceptor = new AuditInterceptor(audit);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'DELETE',
          headers: {},
          route: { path: '/todos/:id' },
          params: { id: 'todo-1' },
          user: { id: 'user-1' },
          id: 'request-2',
        }),
      }),
    } as unknown as ExecutionContext;
    const businessError = new Error('delete rejected');

    await expect(
      lastValueFrom(
        interceptor.intercept(context, {
          handle: () => throwError(() => businessError),
        }),
      ),
    ).rejects.toBe(businessError);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'failure', resourceId: 'todo-1' }),
      expect.objectContaining({ requestId: 'request-2' }),
    );
  });

  it('skips health check, probe, and metrics endpoints from audit recording', async () => {
    const audit = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditServiceClient;
    const interceptor = new AuditInterceptor(audit);

    for (const url of ['/api/health/live', '/healthz', '/ping', '/metrics']) {
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            method: 'GET',
            url,
            headers: {},
            route: { path: url },
          }),
        }),
      } as unknown as ExecutionContext;
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential assertions per health URL.
      await lastValueFrom(interceptor.intercept(context, { handle: () => of({ status: 'ok' }) }));
    }

    expect(audit.record).not.toHaveBeenCalled();
  });
});
