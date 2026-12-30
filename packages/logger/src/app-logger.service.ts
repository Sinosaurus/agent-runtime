import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { LogContextService } from './log-context.service';

export type LogFields = Readonly<Record<string, unknown>>;

export interface LoggerApi {
  trace(message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(error: unknown, message: string, fields?: LogFields): void;
  fatal(error: unknown, message: string, fields?: LogFields): void;
}

class ScopedLogger implements LoggerApi {
  constructor(
    private readonly logger: PinoLogger,
    private readonly bindings: LogFields,
    private readonly logContext: LogContextService,
  ) {}

  private fields(fields: LogFields): LogFields {
    // 可信请求上下文覆盖业务自带同名字段，防止伪造 requestId/actor 等关联信息。
    return { ...fields, ...this.bindings, ...this.logContext.current };
  }

  trace(message: string, fields: LogFields = {}): void {
    this.logger.trace(this.fields(fields), message);
  }

  debug(message: string, fields: LogFields = {}): void {
    this.logger.debug(this.fields(fields), message);
  }

  info(message: string, fields: LogFields = {}): void {
    this.logger.info(this.fields(fields), message);
  }

  warn(message: string, fields: LogFields = {}): void {
    this.logger.warn(this.fields(fields), message);
  }

  error(error: unknown, message: string, fields: LogFields = {}): void {
    this.logger.error({ ...this.fields(fields), err: error }, message);
  }

  fatal(error: unknown, message: string, fields: LogFields = {}): void {
    this.logger.fatal({ ...this.fields(fields), err: error }, message);
  }
}

/**
 * 面向业务代码的结构化日志入口。
 *
 * 推荐在 Service 构造函数中创建一次 scoped logger，使每条日志拥有稳定 context，
 * 同时不修改全局 PinoLogger 单例的上下文。
 */
@Injectable()
export class AppLogger implements LoggerApi {
  constructor(
    private readonly logger: PinoLogger,
    private readonly logContext: LogContextService,
  ) {}

  private fields(fields: LogFields): LogFields {
    return { ...fields, ...this.logContext.current };
  }

  forContext(context: string, bindings: LogFields = {}): LoggerApi {
    return new ScopedLogger(this.logger, { context, ...bindings }, this.logContext);
  }

  trace(message: string, fields: LogFields = {}): void {
    this.logger.trace(this.fields(fields), message);
  }

  debug(message: string, fields: LogFields = {}): void {
    this.logger.debug(this.fields(fields), message);
  }

  info(message: string, fields: LogFields = {}): void {
    this.logger.info(this.fields(fields), message);
  }

  warn(message: string, fields: LogFields = {}): void {
    this.logger.warn(this.fields(fields), message);
  }

  error(error: unknown, message: string, fields: LogFields = {}): void {
    this.logger.error({ ...this.fields(fields), err: error }, message);
  }

  fatal(error: unknown, message: string, fields: LogFields = {}): void {
    this.logger.fatal({ ...this.fields(fields), err: error }, message);
  }
}
