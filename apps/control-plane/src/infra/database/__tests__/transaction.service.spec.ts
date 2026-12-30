import type { AppLogger, LoggerApi } from '@nova-cbb/logger';
import type { DataSource, EntityManager } from 'typeorm';
import { DatabaseTransactionService } from '../transaction.service';

function createMockLogger() {
  const api: LoggerApi = {
    fatal: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
  };
  return { api, logger: { forContext: () => api } as unknown as AppLogger };
}

describe('DatabaseTransactionService', () => {
  it('runs afterCommit hooks only after transaction commits', async () => {
    const events: string[] = [];
    const dataSource = {
      transaction: jest.fn(async (_iso: string, cb: (m: EntityManager) => Promise<unknown>) => {
        const res = await cb({} as EntityManager);
        events.push('committed');
        return res;
      }),
    } as unknown as DataSource;

    const { logger } = createMockLogger();
    const txService = new DatabaseTransactionService(dataSource, logger);

    const value = await txService.runInTransaction(async (ctx) => {
      events.push('work');
      ctx.onAfterCommit(() => {
        events.push('after-commit-mq-and-cache');
      });
      return 'ok';
    });

    expect(value).toBe('ok');
    expect(events).toEqual(['work', 'committed', 'after-commit-mq-and-cache']);
  });

  it('skips afterCommit hooks when transaction rolls back', async () => {
    const hook = jest.fn();
    const dataSource = {
      transaction: jest.fn(async (_iso: string, cb: (m: EntityManager) => Promise<unknown>) =>
        cb({} as EntityManager),
      ),
    } as unknown as DataSource;

    const { logger } = createMockLogger();
    const txService = new DatabaseTransactionService(dataSource, logger);

    await expect(
      txService.runInTransaction(async (ctx) => {
        ctx.onAfterCommit(hook);
        throw new Error('business validation failed');
      }),
    ).rejects.toThrow('business validation failed');

    expect(hook).not.toHaveBeenCalled();
  });

  it('retries transient PostgreSQL serialization/deadlock conflicts (40001 / 40P01)', async () => {
    let calls = 0;
    const dataSource = {
      transaction: jest.fn(async (_iso: string, cb: (m: EntityManager) => Promise<unknown>) => {
        calls += 1;
        if (calls === 1) {
          const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
          throw deadlock;
        }
        return cb({} as EntityManager);
      }),
    } as unknown as DataSource;

    const { api, logger } = createMockLogger();
    const txService = new DatabaseTransactionService(dataSource, logger);

    const result = await txService.runInTransaction(async () => 'recovered', { maxRetries: 2 });
    expect(result).toBe('recovered');
    expect(calls).toBe(2);
    expect(api.warn).toHaveBeenCalledWith(
      expect.stringContaining('retrying PostgreSQL transaction'),
      expect.objectContaining({ pgCode: '40P01' }),
    );
  });
});
