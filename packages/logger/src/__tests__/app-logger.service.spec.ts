import type { PinoLogger } from 'nestjs-pino';
import { AppLogger } from '../app-logger.service';
import { LogContextService } from '../log-context.service';

describe('AppLogger', () => {
  const pino = {
    trace: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    fatal: jest.fn(),
  } as unknown as PinoLogger;

  beforeEach(() => jest.clearAllMocks());

  const createLogger = () => {
    const context = new LogContextService();
    return { context, logger: new AppLogger(pino, context) };
  };

  it('exposes structured log methods to application services', () => {
    const { logger } = createLogger();

    logger.trace('trace event', { traceId: 'trace-1' });
    logger.debug('debug event');
    logger.info('todo created', { todoId: 'todo-1' });
    logger.warn('slow operation', { durationMs: 800 });
    logger.error(new Error('boom'), 'todo failed', { todoId: 'todo-1' });
    logger.fatal(new Error('fatal'), 'process failed');

    expect(pino.trace).toHaveBeenCalledWith({ traceId: 'trace-1' }, 'trace event');
    expect(pino.debug).toHaveBeenCalledWith({}, 'debug event');
    expect(pino.info).toHaveBeenCalledWith({ todoId: 'todo-1' }, 'todo created');
    expect(pino.warn).toHaveBeenCalledWith({ durationMs: 800 }, 'slow operation');
    expect(pino.error).toHaveBeenCalledWith(
      { todoId: 'todo-1', err: expect.any(Error) },
      'todo failed',
    );
    expect(pino.fatal).toHaveBeenCalledWith({ err: expect.any(Error) }, 'process failed');
  });

  it('creates immutable contextual loggers', () => {
    const logger = createLogger().logger.forContext('TodosService', { component: 'todos' });

    logger.warn('slow query', { durationMs: 800 });

    expect(pino.warn).toHaveBeenCalledWith(
      { context: 'TodosService', component: 'todos', durationMs: 800 },
      'slow query',
    );
  });

  it('exposes every scoped level and keeps stable bindings authoritative', () => {
    const logger = createLogger().logger.forContext('OrdersService', { component: 'orders' });
    const failure = new Error('database unavailable');

    logger.trace('trace', { context: 'spoofed' });
    logger.debug('debug');
    logger.info('info');
    logger.error(failure, 'error', { component: 'spoofed' });
    logger.fatal(failure, 'fatal');

    expect(pino.trace).toHaveBeenCalledWith(
      { context: 'OrdersService', component: 'orders' },
      'trace',
    );
    expect(pino.debug).toHaveBeenCalledWith(
      { context: 'OrdersService', component: 'orders' },
      'debug',
    );
    expect(pino.info).toHaveBeenCalledWith(
      { context: 'OrdersService', component: 'orders' },
      'info',
    );
    expect(pino.error).toHaveBeenCalledWith(
      { context: 'OrdersService', component: 'orders', err: failure },
      'error',
    );
    expect(pino.fatal).toHaveBeenCalledWith(
      { context: 'OrdersService', component: 'orders', err: failure },
      'fatal',
    );
  });

  it('uses empty structured fields consistently when optional fields are omitted', () => {
    const { logger } = createLogger();
    const scoped = logger.forContext('DefaultContext');
    const failure = new Error('failure');

    logger.trace('root trace');
    logger.info('root info');
    logger.warn('root warn');
    logger.error(failure, 'root error');
    scoped.trace('scoped trace');
    scoped.warn('scoped warn');
    scoped.error(failure, 'scoped error');

    expect(pino.trace).toHaveBeenCalledWith({}, 'root trace');
    expect(pino.info).toHaveBeenCalledWith({}, 'root info');
    expect(pino.warn).toHaveBeenCalledWith({}, 'root warn');
    expect(pino.error).toHaveBeenCalledWith({ err: failure }, 'root error');
    expect(pino.trace).toHaveBeenCalledWith({ context: 'DefaultContext' }, 'scoped trace');
    expect(pino.warn).toHaveBeenCalledWith({ context: 'DefaultContext' }, 'scoped warn');
    expect(pino.error).toHaveBeenCalledWith(
      { context: 'DefaultContext', err: failure },
      'scoped error',
    );
  });

  it('automatically enriches root and scoped logs across awaited work', async () => {
    const { context, logger } = createLogger();
    const scoped = logger.forContext('OrdersApplication');

    await context.run(
      { requestId: 'request-1', actorId: 'user-1', traceId: 'a'.repeat(32) },
      async () => {
        await Promise.resolve();
        scoped.info('order placed', { requestId: 'spoofed', orderId: 'order-1' });
        logger.warn('root warning');
      },
    );

    expect(pino.info).toHaveBeenCalledWith(
      {
        context: 'OrdersApplication',
        requestId: 'request-1',
        actorId: 'user-1',
        traceId: 'a'.repeat(32),
        orderId: 'order-1',
      },
      'order placed',
    );
    expect(pino.warn).toHaveBeenCalledWith(
      { requestId: 'request-1', actorId: 'user-1', traceId: 'a'.repeat(32) },
      'root warning',
    );
    expect(context.current).toEqual({});
  });
});
