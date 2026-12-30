import { HealthIndicatorService } from '@nestjs/terminus';
import { ReadinessRegistry } from '../health/readiness.registry';

describe('ReadinessRegistry', () => {
  it('aggregates up and down contributors using stable contributor names', async () => {
    const registry = new ReadinessRegistry(new HealthIndicatorService());
    registry.register({
      name: 'database',
      check: () => ({ status: 'up', details: { latencyMs: 4 } }),
    });
    registry.register({
      name: 'redis',
      check: async () => ({ status: 'down', details: { reason: 'ping failed' } }),
    });

    await expect(
      Promise.all(registry.indicators().map((indicator) => indicator())),
    ).resolves.toEqual([
      { database: { status: 'up', latencyMs: 4 } },
      { redis: { status: 'down', reason: 'ping failed' } },
    ]);
  });

  it('converts contributor exceptions into safe down results', async () => {
    const registry = new ReadinessRegistry(new HealthIndicatorService());
    registry.register({
      name: 'object_store',
      check: () => {
        throw new Error('s3://access-key:secret@private-host');
      },
    });

    const [indicator] = registry.indicators();
    await expect(indicator?.()).resolves.toEqual({
      object_store: { status: 'down', message: 'Readiness contributor failed' },
    });
  });

  it('rejects duplicate names and supports lifecycle-safe unregistration', () => {
    const registry = new ReadinessRegistry(new HealthIndicatorService());
    const contributor = { name: 'database', check: () => ({ status: 'up' as const }) };
    const unregister = registry.register(contributor);

    expect(() => registry.register(contributor)).toThrow('already registered');
    unregister();
    expect(registry.indicators()).toHaveLength(0);
    expect(() => registry.register({ name: 'bad name', check: contributor.check })).toThrow(
      'non-empty identifier',
    );
  });
});
