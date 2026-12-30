import { Injectable } from '@nestjs/common';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { ServiceClientError } from './service-client.error';

export interface ServiceRequestContext {
  authorization?: string;
  requestId?: string;
  actorId?: string;
  traceparent?: string;
  tracestate?: string;
}

export interface ServiceRequest {
  service: string;
  baseUrl: string;
  path: string;
  timeoutMs: number;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  context?: ServiceRequestContext;
  headers?: Readonly<Record<string, string>>;
  idempotencyKey?: string;
  validateResponse?: (payload: unknown) => boolean;
}

interface ApiEnvelope<T> {
  data: T;
}

const PROTECTED_HEADERS = new Set([
  'accept',
  'authorization',
  'content-type',
  'cookie',
  'idempotency-key',
  'traceparent',
  'tracestate',
  'x-actor-id',
  'x-request-id',
]);

/**
 * 内部服务统一 HTTP 传输层。
 *
 * 具体服务 client 负责 path 与响应契约，本类只处理安全 Header、超时、错误分类和日志。
 * 默认不自动重试，避免没有幂等保证的写请求产生重复副作用。
 */
@Injectable()
export class ServiceHttpClient {
  private readonly logger: LoggerApi;

  constructor(logger: AppLogger) {
    this.logger = logger.forContext(ServiceHttpClient.name);
  }

  async request<T>(request: ServiceRequest): Promise<T> {
    const url = new URL(
      request.path.replace(/^\//, ''),
      request.baseUrl.endsWith('/') ? request.baseUrl : `${request.baseUrl}/`,
    );
    const headers = this.headers(request);
    const method = request.method ?? 'GET';
    const startedAt = Date.now();

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        signal: AbortSignal.timeout(request.timeoutMs),
      });
    } catch (error) {
      const timedOut = this.isTimeout(error);
      const serviceError = new ServiceClientError(
        request.service,
        timedOut ? `${request.service} request timed out` : `${request.service} is unavailable`,
        undefined,
        true,
        { cause: error, reason: timedOut ? 'timeout' : 'network' },
      );
      this.logFailure(serviceError, request, url, method, startedAt);
      throw serviceError;
    }

    if (!response.ok) {
      const serviceError = new ServiceClientError(
        request.service,
        `${request.service} rejected the request`,
        response.status,
        response.status >= 500 || response.status === 429,
        { reason: 'http' },
      );
      this.logFailure(serviceError, request, url, method, startedAt);
      throw serviceError;
    }
    if (response.status === 204) return undefined as T;

    try {
      const payload: unknown = await response.json();
      const data = this.isEnvelope<T>(payload) ? payload.data : payload;
      // TypeScript 类型在网络边界已消失，成功响应仍必须做运行时校验。
      if (request.validateResponse && !request.validateResponse(data)) {
        throw new TypeError('Response payload validation failed');
      }
      return data as T;
    } catch (error) {
      const serviceError = new ServiceClientError(
        request.service,
        `${request.service} returned an invalid response`,
        response.status,
        false,
        { cause: error, reason: 'invalid-response' },
      );
      this.logFailure(serviceError, request, url, method, startedAt);
      throw serviceError;
    }
  }

  private headers(request: ServiceRequest): Headers {
    const headers = new Headers({ accept: 'application/json' });
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      // 认证、追踪、actor 与幂等字段只能由可信 context/专用参数生成。
      if (PROTECTED_HEADERS.has(name.toLowerCase())) {
        throw new ServiceClientError(
          request.service,
          `Protected downstream header cannot be overridden: ${name}`,
          undefined,
          false,
          { reason: 'invalid-request' },
        );
      }
      headers.set(name, value);
    }
    if (request.body !== undefined) headers.set('content-type', 'application/json');
    if (request.context?.authorization) headers.set('authorization', request.context.authorization);
    if (request.context?.requestId) headers.set('x-request-id', request.context.requestId);
    if (request.context?.actorId) headers.set('x-actor-id', request.context.actorId);
    if (request.context?.traceparent) headers.set('traceparent', request.context.traceparent);
    if (request.context?.tracestate) headers.set('tracestate', request.context.tracestate);
    if (request.idempotencyKey) headers.set('idempotency-key', request.idempotencyKey);
    return headers;
  }

  private isEnvelope<T>(payload: unknown): payload is ApiEnvelope<T> {
    return typeof payload === 'object' && payload !== null && Object.hasOwn(payload, 'data');
  }

  private isTimeout(error: unknown): boolean {
    return error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name);
  }

  private logFailure(
    error: ServiceClientError,
    request: ServiceRequest,
    url: URL,
    method: string,
    startedAt: number,
  ): void {
    const fields = {
      service: request.service,
      method,
      path: url.pathname,
      status: error.status,
      reason: error.reason,
      retryable: error.retryable,
      requestId: request.context?.requestId,
      durationMs: Date.now() - startedAt,
    };
    if (error.retryable || error.reason === 'invalid-response') {
      this.logger.error(error, 'downstream request failed', fields);
      return;
    }
    this.logger.warn('downstream request rejected', fields);
  }
}
