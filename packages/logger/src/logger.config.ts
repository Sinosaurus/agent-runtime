import type { ApplicationConfig, BootstrapConfig } from '@nova-cbb/config';
import { RequestMethod } from '@nestjs/common';
import type { Params } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import { stdSerializers } from 'pino';

const HEADER_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  "req.headers['set-cookie']",
  'request.headers.authorization',
  'request.headers.cookie',
  "request.headers['set-cookie']",
  'httpRequest.headers.authorization',
  'httpRequest.headers.cookie',
  "httpRequest.headers['set-cookie']",
  "res.headers['set-cookie']",
  "response.headers['set-cookie']",
  "httpResponse.headers['set-cookie']",
] as const;

const SENSITIVE_FIELD_NAMES = [
  'authorization',
  'cookie',
  'password',
  'passphrase',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'clientSecret',
  'accessKey',
  'secretKey',
  'apiKey',
] as const;

// fast-redact does not support recursive wildcards. Cover the practical application-log depth
// explicitly so DTOs, request bodies and structured log bindings receive the same protection.
const SENSITIVE_FIELD_PATHS = Array.from({ length: 6 }, (_, depth) =>
  SENSITIVE_FIELD_NAMES.map((field) => `${'*.'.repeat(depth)}${field}`),
).flat();

const REDACT_PATHS = [...HEADER_REDACT_PATHS, ...SENSITIVE_FIELD_PATHS] as const;

const HEALTH_CHECK_URL_PATTERN =
  /(?:^|\/)(?:health(?:\/.*)?|healthz|live|livez|ready|readyz|ping|status|metrics)(?:\/)?(?:\?|$)/i;

const MAX_CAUSE_DEPTH = 4;

export interface SerializedError {
  type: string;
  message: string;
  stack: string;
  code?: string | number;
  status?: number;
  statusCode?: number;
  cause?: SerializedError;
}

/**
 * 判断请求 URL 是否为健康检查 / 探针 / 指标类接口，避免高频探测刷屏日志。
 */
export function isHealthCheckUrl(url?: string): boolean {
  if (!url) return false;
  return HEALTH_CHECK_URL_PATTERN.test(url);
}

/**
 * 统一错误序列化器：确保任意异常（Error、嵌套 cause、非 Error 抛出值）都输出完整堆栈与关键诊断字段。
 */
export function serializeErrorWithStack(error: unknown, depth = 0): SerializedError {
  if (error instanceof Error) {
    const record = error as unknown as Record<string, unknown>;
    const stack =
      typeof error.stack === 'string' && error.stack.trim().length > 0
        ? error.stack
        : `${error.name}: ${error.message}\n${new Error('fallback stack').stack ?? ''}`;

    const serialized: SerializedError = {
      type: error.name || 'Error',
      message: error.message,
      stack,
    };

    if (typeof record.code === 'string' || typeof record.code === 'number') {
      serialized.code = record.code;
    }
    if (typeof record.status === 'number') {
      serialized.status = record.status;
    }
    if (typeof record.statusCode === 'number') {
      serialized.statusCode = record.statusCode;
    }
    if (record.cause !== undefined && depth < MAX_CAUSE_DEPTH) {
      serialized.cause = serializeErrorWithStack(record.cause, depth + 1);
    }
    return serialized;
  }

  const message =
    typeof error === 'string'
      ? error
      : (() => {
          try {
            return JSON.stringify(error);
          } catch {
            return String(error);
          }
        })();

  return {
    type: error === null ? 'Null' : typeof error,
    message,
    stack: new Error(message).stack ?? '',
  };
}

export function createLoggerConfig(
  config: ApplicationConfig,
  environment: BootstrapConfig['NODE_ENV'],
): Params {
  return {
    // Nest 11/path-to-regexp requires a named wildcard. This avoids the legacy `*` route fallback.
    forRoutes: [{ path: '{*path}', method: RequestMethod.ALL }],
    pinoHttp: {
      level: config.log.level,
      base: { service: config.app.name, environment },
      messageKey: 'message',
      timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
      formatters: {
        level: (label) => ({ level: label }),
      },
      customAttributeKeys: {
        req: 'httpRequest',
        res: 'httpResponse',
        err: 'error',
        reqId: 'requestId',
        responseTime: 'durationMs',
      },
      serializers: {
        req: stdSerializers.req,
        res: stdSerializers.res,
        err: (error: unknown) => serializeErrorWithStack(error),
        error: (error: unknown) => serializeErrorWithStack(error),
      },
      genReqId: (request, response) => {
        const incoming = request.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && incoming.trim().length > 0 ? incoming : randomUUID();
        response.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: {
        ignore: (request) => isHealthCheckUrl(request.url),
      },
      customLogLevel: (_request, response, error) => {
        if (error || response.statusCode >= 500) return 'error';
        if (response.statusCode >= 400) return 'warn';
        return 'info';
      },
      redact: [...REDACT_PATHS],
    },
  };
}
