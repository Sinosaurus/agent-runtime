import type { ReadinessRegistry } from '@nova-cbb/platform-http';
import type { DataSource } from 'typeorm';
import { DatabaseReadinessContributor } from '../database.module';

describe('DatabaseReadinessContributor', () => {
  it('registers, verifies the connection and unregisters on shutdown', async () => {
    const unregister = jest.fn();
    const readiness = { register: jest.fn(() => unregister) } as unknown as ReadinessRegistry;
    const dataSource = {
      isInitialized: true,
      query: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    } as unknown as DataSource;
    const contributor = new DatabaseReadinessContributor(dataSource, readiness);

    contributor.onModuleInit();
    await expect(contributor.check()).resolves.toEqual({ status: 'up' });
    expect(dataSource.query).toHaveBeenCalledWith('SELECT 1');

    contributor.onModuleDestroy();
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it('reports an uninitialized connection as down without querying it', async () => {
    const dataSource = { isInitialized: false, query: jest.fn() } as unknown as DataSource;
    const contributor = new DatabaseReadinessContributor(dataSource, {
      register: jest.fn(),
    } as unknown as ReadinessRegistry);

    await expect(contributor.check()).resolves.toEqual({ status: 'down' });
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
