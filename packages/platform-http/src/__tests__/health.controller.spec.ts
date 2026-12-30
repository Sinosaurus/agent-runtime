import type { HealthCheckService, MemoryHealthIndicator } from '@nestjs/terminus';
import { HealthController } from '../health/health.controller';
import type { ReadinessRegistry } from '../health/readiness.registry';

describe('HealthController', () => {
  it('keeps liveness independent from downstream dependencies', () => {
    const controller = new HealthController(
      {} as HealthCheckService,
      {} as MemoryHealthIndicator,
      {
        indicators: jest.fn(),
      } as unknown as ReadinessRegistry,
    );

    expect(controller.live()).toEqual({ status: 'ok' });
  });

  it('combines the heap threshold with all registered readiness indicators', async () => {
    const memoryResult = { memory_heap: { status: 'up' } };
    const databaseResult = { database: { status: 'up' } };
    const memory = {
      checkHeap: jest.fn().mockResolvedValue(memoryResult),
    } as unknown as MemoryHealthIndicator;
    const database = jest.fn().mockResolvedValue(databaseResult);
    const readiness = {
      indicators: jest.fn(() => [database]),
    } as unknown as ReadinessRegistry;
    const health = {
      check: jest.fn(async (checks: Array<() => Promise<unknown>>) =>
        Promise.all(checks.map((x) => x())),
      ),
    } as unknown as HealthCheckService;

    const result = await new HealthController(health, memory, readiness).ready();

    expect(result).toEqual([memoryResult, databaseResult]);
    expect(memory.checkHeap).toHaveBeenCalledWith('memory_heap', 512 * 1024 * 1024);
    expect(readiness.indicators).toHaveBeenCalledTimes(1);
    expect(database).toHaveBeenCalledTimes(1);
  });
});
