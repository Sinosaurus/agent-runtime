import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { firstValueFrom, of } from 'rxjs';
import { ApiResponseInterceptor } from '../common/http/api-response.interceptor';

const context = (path: string): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ path, id: 'request-1' }),
      getResponse: () => ({ statusCode: 200 }),
    }),
  }) as unknown as ExecutionContext;

describe('ApiResponseInterceptor', () => {
  it('wraps business responses in the shared envelope', async () => {
    const next = { handle: () => of({ ok: true }) } as CallHandler;
    const value = await firstValueFrom(
      new ApiResponseInterceptor().intercept(context('/api/todos'), next),
    );

    expect(value).toMatchObject({
      code: 200,
      message: 'success',
      data: { ok: true },
      requestId: 'request-1',
    });
  });

  it('does not wrap health responses for Kubernetes probes', async () => {
    const next = { handle: () => of({ status: 'ok' }) } as CallHandler;
    const value = await firstValueFrom(
      new ApiResponseInterceptor().intercept(context('/internal/health/live'), next),
    );

    expect(value).toEqual({ status: 'ok' });
  });

  it('does not wrap MCP Streamable HTTP endpoints', async () => {
    const next = { handle: () => of({ jsonrpc: '2.0', id: 1, result: {} }) } as CallHandler;
    const value = await firstValueFrom(
      new ApiResponseInterceptor().intercept(context('/api/mcp'), next),
    );

    expect(value).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
  });
});
