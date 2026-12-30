import { Logger } from '@nestjs/common';
import type { ApolloClient } from '../apollo-client';
import { AppConfigService } from '../app-config.service';
import { parseApplicationConfig } from '../application-config';
import { loadBootstrapConfig } from '../bootstrap-config';

describe('AppConfigService', () => {
  const apollo = {
    commitPrepared: jest.fn(),
    discardPrepared: jest.fn(),
    prepare: jest.fn(),
    saveCache: jest.fn(),
    startWatching: jest.fn(),
    stopWatching: jest.fn(),
    watching: false,
  };
  const bootstrap = loadBootstrapConfig({
    APOLLO_ENABLED: 'true',
    APOLLO_REFRESH_INTERVAL_MS: '10000',
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('validates, commits, caches and publishes changed configuration', async () => {
    apollo.prepare.mockResolvedValue({ app: { port: 3100 } });
    apollo.saveCache.mockResolvedValue(undefined);
    const service = createService();
    const listener = jest.fn();
    const unsubscribe = service.onChange(listener);

    await expect(service.refresh(['application.yml'])).resolves.toBe(true);
    expect(service.current.app.port).toBe(3100);
    expect(Object.isFrozen(service.current)).toBe(true);
    expect(apollo.prepare).toHaveBeenCalledWith(['application.yml']);
    expect(apollo.commitPrepared).toHaveBeenCalledWith(service.current);
    expect(apollo.saveCache).toHaveBeenCalledWith();
    expect(listener).toHaveBeenCalledWith(service.current);
    expect(service.status).toMatchObject({ revision: 2, source: 'apollo' });

    unsubscribe();
    apollo.prepare.mockResolvedValue({ app: { port: 3200 } });
    await service.refresh();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the last valid snapshot when remote configuration is invalid', async () => {
    const service = createService();
    apollo.prepare.mockResolvedValue({ app: { port: 70_000 } });

    await expect(service.refresh()).resolves.toBe(false);
    expect(service.current.app.port).toBe(3000);
    expect(apollo.discardPrepared).toHaveBeenCalledTimes(1);
    expect(apollo.commitPrepared).not.toHaveBeenCalled();
    expect(service.status).toMatchObject({ source: 'local', lastErrorAt: expect.any(String) });
  });

  it('rejects a production refresh that violates environment safety invariants', async () => {
    const productionBootstrap = loadBootstrapConfig({
      NODE_ENV: 'production',
      APOLLO_ENABLED: 'true',
      APOLLO_REFRESH_INTERVAL_MS: '10000',
    });
    const initial = parseApplicationConfig(
      {
        database: { url: 'postgresql://orders:strong-password@postgres.internal:5432/orders' },
        redis: { nodes: [{ host: 'redis.internal', port: 6379 }] },
        minio: {
          endpoint: 'minio.internal',
          accessKey: 'orders-service',
          secretKey: 'strong-secret',
        },
      },
      { environment: 'production' },
    );
    const service = new AppConfigService(
      productionBootstrap,
      apollo as unknown as ApolloClient,
      initial,
    );
    apollo.prepare.mockResolvedValue({
      database: { url: 'postgresql://app:app@postgres.internal:5432/orders' },
      redis: { nodes: [{ host: 'redis.internal', port: 6379 }] },
      minio: {
        endpoint: 'minio.internal',
        accessKey: 'orders-service',
        secretKey: 'strong-secret',
      },
    });

    await expect(service.refresh()).resolves.toBe(false);
    expect(service.current.database.url).toContain('orders:strong-password');
    expect(apollo.discardPrepared).toHaveBeenCalledTimes(1);
    expect(apollo.commitPrepared).not.toHaveBeenCalled();
    expect(service.status.lastError).toContain('database credentials');
  });

  it('applies a valid snapshot even when cache persistence fails', async () => {
    const service = createService();
    apollo.prepare.mockResolvedValue({ app: { port: 3100 } });
    apollo.saveCache.mockRejectedValue(new Error('read-only filesystem'));

    await expect(service.refresh()).resolves.toBe(true);
    expect(service.current.app.port).toBe(3100);
    expect(Logger.prototype.warn).toHaveBeenCalled();
  });

  it('records a successful reconciliation without publishing an unchanged snapshot', async () => {
    const service = createService();
    const listener = jest.fn();
    service.onChange(listener);
    apollo.prepare.mockResolvedValue({});
    apollo.saveCache.mockResolvedValue(undefined);

    await expect(service.refresh()).resolves.toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(service.status).toMatchObject({ revision: 1, source: 'apollo' });
  });

  it('isolates failing change listeners', async () => {
    const service = createService();
    service.onChange(() => {
      throw new Error('listener failed');
    });
    apollo.prepare.mockResolvedValue({ app: { port: 3100 } });
    apollo.saveCache.mockResolvedValue(undefined);

    await expect(service.refresh()).resolves.toBe(true);
    expect(service.current.app.port).toBe(3100);
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      'Application configuration listener failed',
      expect.any(String),
    );
  });

  it('starts one reconciliation timer and a long-poll watcher, then shuts down', async () => {
    jest.useFakeTimers();
    const service = createService();
    apollo.prepare.mockResolvedValue({});
    apollo.saveCache.mockResolvedValue(undefined);
    service.startRefresh();
    service.startRefresh();

    expect(jest.getTimerCount()).toBe(1);
    expect(apollo.startWatching).toHaveBeenCalledTimes(1);
    const [changeHandler, errorHandler] = apollo.startWatching.mock.calls[0]!;
    await changeHandler(['application']);
    errorHandler('poll failed');
    expect(apollo.prepare).toHaveBeenCalledWith(['application']);
    expect(service.status.lastError).toBe('poll failed');
    service.onApplicationShutdown();
    expect(jest.getTimerCount()).toBe(0);
    expect(apollo.stopWatching).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  function createService(): AppConfigService {
    return new AppConfigService(
      bootstrap,
      apollo as unknown as ApolloClient,
      parseApplicationConfig({}),
    );
  }
});
