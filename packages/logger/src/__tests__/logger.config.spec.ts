import { parseApplicationConfig } from '@nova-cbb/config';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import { pino, type LoggerOptions } from 'pino';
import type { Options } from 'pino-http';
import { createLoggerConfig, isHealthCheckUrl, serializeErrorWithStack } from '../logger.config';

describe('createLoggerConfig', () => {
  it('uses a stable enterprise log envelope', () => {
    const config = createLoggerConfig(
      parseApplicationConfig({ app: { name: 'orders-web' }, log: { level: 'debug' } }),
      'production',
    ).pinoHttp;

    expect(config).toMatchObject({
      level: 'debug',
      base: { service: 'orders-web', environment: 'production' },
      messageKey: 'message',
      customAttributeKeys: {
        req: 'httpRequest',
        res: 'httpResponse',
        err: 'error',
        reqId: 'requestId',
        responseTime: 'durationMs',
      },
    });
    expect(config).toHaveProperty('redact');
  });

  it('keeps an incoming request id and returns it to the caller', () => {
    const config = createLoggerConfig(parseApplicationConfig({}), 'test').pinoHttp as Options;
    if (!config.genReqId) {
      throw new Error('Expected pino-http request id generator');
    }
    const request = {
      headers: { 'x-request-id': 'trace-123' },
    } as unknown as IncomingMessage;
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;

    expect(config.genReqId(request, response)).toBe('trace-123');
    expect(response.setHeader).toHaveBeenCalledWith('x-request-id', 'trace-123');
  });

  it('generates a request id when the incoming value is missing or blank', () => {
    const config = createLoggerConfig(parseApplicationConfig({}), 'test').pinoHttp as Options;
    if (!config.genReqId) throw new Error('Expected pino-http request id generator');
    const response = { setHeader: jest.fn() } as unknown as ServerResponse;

    const generated = config.genReqId(
      { headers: { 'x-request-id': '  ' } } as unknown as IncomingMessage,
      response,
    );

    expect(generated).toMatch(/^[0-9a-f-]{36}$/i);
    expect(response.setHeader).toHaveBeenCalledWith('x-request-id', generated);
  });

  it('suppresses probe noise and classifies HTTP log severity', () => {
    const config = createLoggerConfig(parseApplicationConfig({}), 'test').pinoHttp as Options;
    const ignore = typeof config.autoLogging === 'object' ? config.autoLogging.ignore : undefined;
    expect(ignore?.({ url: '/health' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/api/health' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/api/health/live' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/api/health/ready?full=true' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/healthz' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/readyz' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/livez' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/actuator/health' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/ping' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/metrics' } as IncomingMessage)).toBe(true);
    expect(ignore?.({ url: '/api/orders' } as IncomingMessage)).toBe(false);
    expect(ignore?.({ url: '/api/agent/parse' } as IncomingMessage)).toBe(false);
    expect(isHealthCheckUrl(undefined)).toBe(false);

    const level = config.customLogLevel;
    if (!level) throw new Error('Expected custom HTTP log level');
    expect(level({} as IncomingMessage, { statusCode: 200 } as ServerResponse, undefined)).toBe(
      'info',
    );
    expect(level({} as IncomingMessage, { statusCode: 404 } as ServerResponse, undefined)).toBe(
      'warn',
    );
    expect(level({} as IncomingMessage, { statusCode: 503 } as ServerResponse, undefined)).toBe(
      'error',
    );
    expect(
      level({} as IncomingMessage, { statusCode: 200 } as ServerResponse, new Error('boom')),
    ).toBe('error');
  });

  it('emits ISO timestamps and string log levels', () => {
    const config = createLoggerConfig(parseApplicationConfig({}), 'test').pinoHttp as Options;
    expect(typeof config.timestamp === 'function' ? config.timestamp() : '').toMatch(
      /^,"timestamp":"\d{4}-\d{2}-\d{2}T/,
    );
    expect(config.formatters?.level?.('debug', 20)).toEqual({ level: 'debug' });
  });

  it('redacts real HTTP aliases and nested sensitive values from emitted logs', () => {
    const config = createLoggerConfig(parseApplicationConfig({}), 'production').pinoHttp as Options;
    const chunks: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const logger = pino({ redact: config.redact } as LoggerOptions, destination);

    logger.info({
      httpRequest: {
        headers: { authorization: 'Bearer production-token', cookie: 'session=top-secret' },
        body: { credentials: { password: 'customer-password' } },
      },
      request: { headers: { authorization: 'Bearer legacy-token' } },
      integration: { clientSecret: 'downstream-secret' },
    });

    const output = chunks.join('');
    expect(output).toContain('[Redacted]');
    expect(output).not.toContain('production-token');
    expect(output).not.toContain('top-secret');
    expect(output).not.toContain('customer-password');
    expect(output).not.toContain('legacy-token');
    expect(output).not.toContain('downstream-secret');
  });

  it('always emits full error stacks including nested causes and non-Error throws', () => {
    const rootCause = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    const topError = Object.assign(new Error('upstream failed', { cause: rootCause }), {
      statusCode: 502,
    });

    const serialized = serializeErrorWithStack(topError);
    expect(serialized.type).toBe('Error');
    expect(serialized.message).toBe('upstream failed');
    expect(serialized.statusCode).toBe(502);
    expect(serialized.stack).toContain('upstream failed');
    expect(serialized.cause?.message).toBe('connection reset');
    expect(serialized.cause?.code).toBe('ECONNRESET');
    expect(serialized.cause?.stack).toContain('connection reset');

    const stringError = serializeErrorWithStack('raw string failure');
    expect(stringError.type).toBe('string');
    expect(stringError.message).toBe('raw string failure');
    expect(stringError.stack).toContain('raw string failure');

    // Verify end-to-end emission through pino serializers
    const config = createLoggerConfig(parseApplicationConfig({}), 'production').pinoHttp as Options;
    const chunks: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const logger = pino({ serializers: config.serializers } as LoggerOptions, destination);
    logger.error({ err: topError }, 'request failed');

    const parsed = JSON.parse(chunks.join('')) as {
      err?: { stack?: string; cause?: { stack?: string } };
    };
    expect(parsed.err?.stack).toContain('upstream failed');
    expect(parsed.err?.cause?.stack).toContain('connection reset');
  });
});
