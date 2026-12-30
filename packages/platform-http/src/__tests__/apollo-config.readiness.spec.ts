import type { AppConfigService, BootstrapConfig } from '@nova-cbb/config';
import { ApolloConfigReadinessContributor } from '../health/apollo-config.readiness';

const bootstrap = (enabled: boolean) => ({ APOLLO_ENABLED: enabled }) as BootstrapConfig;
const config = (source: 'apollo' | 'cache' | 'local', lastErrorAt?: string) =>
  ({
    status: {
      source,
      revision: 3,
      watching: true,
      lastSuccessAt: '2026-08-25T00:00:00.000Z',
      lastErrorAt,
    },
  }) as AppConfigService;

describe('ApolloConfigReadinessContributor', () => {
  it('is up when Apollo is disabled', () => {
    expect(new ApolloConfigReadinessContributor(config('local'), bootstrap(false)).check()).toEqual(
      expect.objectContaining({
        status: 'up',
        details: expect.objectContaining({ enabled: false }),
      }),
    );
  });

  it.each(['apollo', 'cache'] as const)('accepts a valid %s snapshot', (source) => {
    expect(new ApolloConfigReadinessContributor(config(source), bootstrap(true)).check()).toEqual(
      expect.objectContaining({ status: 'up', details: expect.objectContaining({ source }) }),
    );
  });

  it('marks local fallback down when Apollo is required', () => {
    expect(new ApolloConfigReadinessContributor(config('local'), bootstrap(true)).check()).toEqual(
      expect.objectContaining({
        status: 'down',
        details: expect.objectContaining({ source: 'local', reason: expect.any(String) }),
      }),
    );
  });

  it('reports a transient refresh failure as degraded while retaining a valid snapshot', () => {
    expect(
      new ApolloConfigReadinessContributor(
        config('apollo', '2026-08-25T00:01:00.000Z'),
        bootstrap(true),
      ).check(),
    ).toEqual(
      expect.objectContaining({
        status: 'up',
        details: expect.objectContaining({ degraded: true }),
      }),
    );
  });
});
