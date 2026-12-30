import type { ApolloConfigReadinessContributor } from '../health/apollo-config.readiness';
import { HealthModule } from '../health/health.module';
import type { ReadinessRegistry } from '../health/readiness.registry';

describe('HealthModule', () => {
  it('registers and unregisters the Apollo contributor with module lifecycle', () => {
    const unregister = jest.fn();
    const readiness = { register: jest.fn(() => unregister) } as unknown as ReadinessRegistry;
    const apollo = {
      name: 'apollo_config',
      check: jest.fn(),
    } as unknown as ApolloConfigReadinessContributor;
    const module = new HealthModule(readiness, apollo);

    module.onModuleInit();
    expect(readiness.register).toHaveBeenCalledWith(apollo);

    module.onModuleDestroy();
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it('can be destroyed safely before registration completes', () => {
    const module = new HealthModule(
      { register: jest.fn() } as unknown as ReadinessRegistry,
      {
        name: 'apollo_config',
      } as ApolloConfigReadinessContributor,
    );

    expect(() => module.onModuleDestroy()).not.toThrow();
  });
});
