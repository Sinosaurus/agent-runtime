import { Test, type TestingModule } from '@nestjs/testing';
import { ApolloClient } from '../apollo-client';
import { AppConfigService } from '../app-config.service';
import { ApplicationConfigModule, BOOTSTRAP_CONFIG } from '../application-config.module';
import type { BootstrapConfig } from '../bootstrap-config';

describe('ApplicationConfigModule', () => {
  const originalEnvironment = process.env;
  let moduleRef: TestingModule | undefined;

  beforeEach(() => {
    process.env = {
      ...originalEnvironment,
      NODE_ENV: 'test',
      APOLLO_APP_ID: 'module-test-service',
      APOLLO_ENABLED: 'false',
    };
  });

  afterEach(async () => {
    await moduleRef?.close();
    moduleRef = undefined;
    process.env = originalEnvironment;
    jest.restoreAllMocks();
  });

  it('boots with validated local defaults when Apollo is disabled', async () => {
    moduleRef = await Test.createTestingModule({ imports: [ApplicationConfigModule] }).compile();

    const bootstrap = moduleRef.get<BootstrapConfig>(BOOTSTRAP_CONFIG);
    const config = moduleRef.get(AppConfigService);

    expect(bootstrap).toMatchObject({ NODE_ENV: 'test', APOLLO_ENABLED: false });
    expect(config.current.app.name).toBe('module-test-service');
    expect(config.status).toMatchObject({ source: 'local', revision: 1, watching: false });
  });

  it('commits a valid Apollo snapshot and starts refresh', async () => {
    process.env.APOLLO_ENABLED = 'true';
    process.env.APOLLO_REFRESH_INTERVAL_MS = '10000';
    jest.spyOn(ApolloClient.prototype, 'prepare').mockResolvedValue({
      app: { port: 3100 },
      common_pg: {
        enabled: true,
        url: 'postgresql://app_user:secret@postgres.internal:5432/app',
      },
      common_redis: {
        enabled: true,
        mode: 'cluster',
        nodes: [
          { host: 'redis-0.internal', port: 6379 },
          { host: 'redis-1.internal', port: 6380 },
        ],
      },
    });
    const commit = jest.spyOn(ApolloClient.prototype, 'commitPrepared').mockImplementation();
    jest.spyOn(ApolloClient.prototype, 'saveCache').mockResolvedValue();
    const watch = jest.spyOn(ApolloClient.prototype, 'startWatching').mockImplementation();

    moduleRef = await Test.createTestingModule({ imports: [ApplicationConfigModule] }).compile();

    const config = moduleRef.get(AppConfigService);
    expect(config.current.app.port).toBe(3100);
    expect(config.current.database).toMatchObject({
      enabled: true,
      url: 'postgresql://app_user:secret@postgres.internal:5432/app',
    });
    expect(config.current.redis).toMatchObject({
      enabled: true,
      mode: 'cluster',
      nodes: [
        { host: 'redis-0.internal', port: 6379 },
        { host: 'redis-1.internal', port: 6380 },
      ],
    });
    expect(config.status.source).toBe('apollo');
    expect(commit).toHaveBeenCalledWith(config.current);
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it('uses a valid cache when Apollo is unavailable', async () => {
    process.env.APOLLO_ENABLED = 'true';
    process.env.APOLLO_REFRESH_INTERVAL_MS = '10000';
    process.env.APOLLO_STARTUP_STRATEGY = 'cache-fallback';
    jest.spyOn(ApolloClient.prototype, 'prepare').mockRejectedValue(new Error('offline'));
    jest.spyOn(ApolloClient.prototype, 'loadCache').mockResolvedValue({ app: { port: 3200 } });
    jest.spyOn(ApolloClient.prototype, 'startWatching').mockImplementation();

    moduleRef = await Test.createTestingModule({ imports: [ApplicationConfigModule] }).compile();

    expect(moduleRef.get(AppConfigService).current.app.port).toBe(3200);
    expect(moduleRef.get(AppConfigService).status.source).toBe('cache');
  });

  it('uses validated local defaults only when local fallback is explicitly selected', async () => {
    process.env.APOLLO_ENABLED = 'true';
    process.env.APOLLO_REFRESH_INTERVAL_MS = '10000';
    process.env.APOLLO_STARTUP_STRATEGY = 'local-fallback';
    jest.spyOn(ApolloClient.prototype, 'prepare').mockRejectedValue(new Error('offline'));
    jest.spyOn(ApolloClient.prototype, 'loadCache').mockResolvedValue(null);
    jest.spyOn(ApolloClient.prototype, 'startWatching').mockImplementation();

    moduleRef = await Test.createTestingModule({ imports: [ApplicationConfigModule] }).compile();

    expect(moduleRef.get(AppConfigService).status.source).toBe('local');
    expect(moduleRef.get(AppConfigService).current.app.name).toBe('module-test-service');
  });

  it('rejects cache fallback when neither Apollo nor cache is available', async () => {
    process.env.APOLLO_ENABLED = 'true';
    process.env.APOLLO_STARTUP_STRATEGY = 'cache-fallback';
    jest.spyOn(ApolloClient.prototype, 'prepare').mockRejectedValue(new Error('offline'));
    jest.spyOn(ApolloClient.prototype, 'loadCache').mockResolvedValue(null);

    await expect(
      Test.createTestingModule({ imports: [ApplicationConfigModule] }).compile(),
    ).rejects.toThrow('no valid local cache');
  });

  it('fails startup when fail-fast Apollo loading fails', async () => {
    process.env.APOLLO_ENABLED = 'true';
    process.env.APOLLO_STARTUP_STRATEGY = 'fail-fast';
    jest.spyOn(ApolloClient.prototype, 'prepare').mockRejectedValue(new Error('apollo offline'));

    await expect(
      Test.createTestingModule({ imports: [ApplicationConfigModule] }).compile(),
    ).rejects.toThrow('apollo offline');
  });
});
