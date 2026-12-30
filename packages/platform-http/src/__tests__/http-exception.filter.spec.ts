import { BadRequestException, HttpException, type ArgumentsHost } from '@nestjs/common';
import type { AppLogger } from '@nova-cbb/logger';
import { ServiceClientError } from '@nova-cbb/service-clients';
import { HttpExceptionFilter } from '../common/errors/http-exception.filter';

describe('HttpExceptionFilter', () => {
  it('maps remote service failures to a safe bad gateway response', () => {
    const scopedLogger = { error: jest.fn() };
    const logger = { forContext: jest.fn(() => scopedLogger) } as unknown as AppLogger;
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ id: 'request-1' }),
      }),
    } as unknown as ArgumentsHost;

    new HttpExceptionFilter(logger).catch(
      new ServiceClientError('message-service', 'remote details', 500, true),
      host,
    );

    expect(status).toHaveBeenCalledWith(502);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 502,
        message: 'message-service is unavailable',
        requestId: 'request-1',
      }),
    );
  });

  it.each([
    [new HttpException('short message', 418), 418, 'short message'],
    [
      new BadRequestException({ message: ['title must not be empty'] }),
      400,
      ['title must not be empty'],
    ],
    [new BadRequestException({ reason: 'invalid' }), 400, 'Bad Request Exception'],
  ])('preserves safe Nest HTTP errors', (exception, expectedStatus, expectedMessage) => {
    const { exceptionFilter, status, json, log } = createFilter();

    invokeFilter(exceptionFilter, exception, createHost(status));

    expect(status).toHaveBeenCalledWith(expectedStatus);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: expectedStatus,
        message: expectedMessage,
        requestId: 'request-1',
      }),
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it('hides unknown internal error details and emits a correlated error log', () => {
    const { exceptionFilter, status, json, log } = createFilter();
    const failure = new Error('postgresql://user:secret@internal/database');

    invokeFilter(exceptionFilter, failure, createHost(status));

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 500,
        message: 'Internal server error',
        errorId: expect.any(String),
      }),
    );
    expect(JSON.stringify(jest.mocked(json).mock.calls)).not.toContain('secret@internal');
    expect(log.error).toHaveBeenCalledWith(failure, 'unhandled request error', {
      errorId: expect.any(String),
    });
  });
});

function createFilter() {
  const log = { error: jest.fn() };
  const logger = { forContext: jest.fn(() => log) } as unknown as AppLogger;
  const json = jest.fn();
  const status = jest.fn(() => ({ json }));
  return { exceptionFilter: new HttpExceptionFilter(logger), status, json, log };
}

function createHost(status: jest.Mock): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({ id: 'request-1' }),
    }),
  } as unknown as ArgumentsHost;
}

function invokeFilter(
  exceptionFilter: HttpExceptionFilter,
  exception: unknown,
  host: ArgumentsHost,
): void {
  Reflect.apply(HttpExceptionFilter.prototype.catch, exceptionFilter, [exception, host]);
}
