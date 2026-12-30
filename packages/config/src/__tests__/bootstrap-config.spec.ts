import { loadBootstrapConfig } from '../bootstrap-config';

describe('loadBootstrapConfig', () => {
  it('provides safe local defaults', () => {
    expect(loadBootstrapConfig({})).toMatchObject({
      NODE_ENV: 'development',
      APOLLO_ENABLED: false,
      APOLLO_APP_ID: 'microservices-api',
      APOLLO_STARTUP_STRATEGY: 'cache-fallback',
      APOLLO_LONG_POLL_ENABLED: true,
      OTEL_ENABLED: false,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel-collector:4318',
      OTEL_EXPORT_INTERVAL_MS: 60_000,
      OTEL_TRACE_SAMPLE_RATIO: 0.1,
    });
  });

  it('coerces environment strings and rejects invalid values', () => {
    expect(
      loadBootstrapConfig({
        APOLLO_ENABLED: 'true',
        APOLLO_REFRESH_INTERVAL_MS: '15000',
        PORT: '3001',
      }),
    ).toMatchObject({ APOLLO_ENABLED: true, APOLLO_REFRESH_INTERVAL_MS: 15_000, PORT: 3001 });
    expect(() => loadBootstrapConfig({ APOLLO_REFRESH_INTERVAL_MS: '100' })).toThrow(
      'Invalid Apollo bootstrap configuration',
    );
    expect(() => loadBootstrapConfig({ APOLLO_CLIENT_IP: 'not-an-ip' })).toThrow(
      'Invalid Apollo bootstrap configuration',
    );
    expect(loadBootstrapConfig({ APOLLO_CLIENT_IP: '' }).APOLLO_CLIENT_IP).toBeUndefined();
    expect(() =>
      loadBootstrapConfig({ APOLLO_RETRY_MIN_DELAY_MS: '5000', APOLLO_RETRY_MAX_DELAY_MS: '1000' }),
    ).toThrow('Invalid Apollo bootstrap configuration');
    expect(() => loadBootstrapConfig({ PORT: '70000' })).toThrow(
      'Invalid Apollo bootstrap configuration',
    );
    expect(() => loadBootstrapConfig({ OTEL_TRACE_SAMPLE_RATIO: '1.1' })).toThrow(
      'Invalid Apollo bootstrap configuration',
    );
    expect(() => loadBootstrapConfig({ OTEL_SERVICE_NAME: '  ' })).toThrow(
      'Invalid Apollo bootstrap configuration',
    );
  });

  it('requires Apollo-backed application configuration in production', () => {
    expect(() => loadBootstrapConfig({ NODE_ENV: 'production' })).toThrow(
      'APOLLO_ENABLED must be true in production',
    );
    expect(() =>
      loadBootstrapConfig({
        NODE_ENV: 'production',
        APOLLO_ENABLED: 'true',
        APOLLO_STARTUP_STRATEGY: 'local-fallback',
      }),
    ).toThrow('APOLLO_STARTUP_STRATEGY cannot be local-fallback in production');
    expect(
      loadBootstrapConfig({
        NODE_ENV: 'production',
        APOLLO_ENABLED: 'true',
        APOLLO_STARTUP_STRATEGY: 'cache-fallback',
      }),
    ).toMatchObject({ NODE_ENV: 'production', APOLLO_ENABLED: true });
  });
});
