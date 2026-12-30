import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import type { LogFields } from './app-logger.service';

/**
 * 请求/异步任务级日志上下文，作用类似轻量 MDC。
 * AsyncLocalStorage 可跨 await 保留关联字段，同时不会修改全局共享状态。
 */
@Injectable()
export class LogContextService {
  private readonly storage = new AsyncLocalStorage<LogFields>();

  get current(): LogFields {
    return this.storage.getStore() ?? {};
  }

  run<T>(fields: LogFields, callback: () => T): T {
    return this.storage.run(Object.freeze({ ...fields }), callback);
  }
}
