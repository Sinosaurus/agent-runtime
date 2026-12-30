import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Injectable,
  type ExceptionFilter,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { ServiceClientError } from '@nova-cbb/service-clients';
import type { Request, Response } from 'express';

@Catch()
@Injectable()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger: LoggerApi;

  constructor(logger: AppLogger) {
    this.logger = logger.forContext(HttpExceptionFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request & { id?: string }>();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : exception instanceof ServiceClientError
          ? HttpStatus.BAD_GATEWAY
          : HttpStatus.INTERNAL_SERVER_ERROR;
    const errorId = randomUUID();
    if (status >= 500) this.logger.error(exception, 'unhandled request error', { errorId });

    let message: string | unknown[];
    if (exception instanceof HttpException) {
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
      } else if (typeof res === 'object' && res !== null && 'message' in res) {
        message = (res as { message: string | unknown[] }).message;
      } else {
        message = exception.message;
      }
    } else if (exception instanceof ServiceClientError) {
      message = `${exception.service} is unavailable`;
    } else {
      message = 'Internal server error';
    }

    response.status(status).json({
      code: status,
      message,
      data: null,
      errorId,
      requestId: request.id,
      timestamp: Date.now(),
    });
  }
}
