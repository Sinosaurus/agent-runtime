import { create, type AxiosInstance } from 'axios';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApolloClient } from '../apollo-client';
import {
  APPLICATION_CONFIG_SCHEMA_VERSION,
  normalizeApplicationConfigInput,
  parseApplicationConfig,
} from '../application-config';
import { loadBootstrapConfig } from '../bootstrap-config';

jest.mock('axios', () => ({ create: jest.fn() }));

describe('ApolloClient', () => {
  const get = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(create).mockReturnValue({ get } as unknown as AxiosInstance);
  });

  it('parses YAML and deep-merges namespaces in declared order', async () => {
    get
      .mockResolvedValueOnce({
        status: 200,
        data: {
          configurations: {
            content:
              'database:\n  host: common-db\n  options:\n    timeout: 1000\nitems: [one, two]\n',
          },
          releaseKey: 'common-v1',
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          configurations: {
            content:
              'database:\n  host: service-db\n  options:\n    ssl: true\nitems: [override]\n',
          },
          releaseKey: 'service-v1',
        },
      });
    const client = new ApolloClient(
      loadBootstrapConfig({
        APOLLO_NAMESPACES: 'common.yml, service.yml',
        APOLLO_ACCESS_KEY: 'secret',
      }),
    );

    const candidate = await client.prepare();
    expect(candidate).toEqual({
      database: { host: 'service-db', options: { ssl: true, timeout: 1000 } },
      items: ['override'],
    });
    client.commitPrepared(candidate);
    expect(get).toHaveBeenNthCalledWith(
      1,
      '/configs/microservices-api/default/common.yml',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: expect.stringMatching(/^Apollo /) }),
        timeout: 10_000,
      }),
    );
  });

  it('supports properties and JSON namespaces and rejects unsupported root values', async () => {
    get
      .mockResolvedValueOnce({
        status: 200,
        data: { configurations: { 'database.host': 'db', 'database.port': '5432' } },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: { configurations: { content: '{"database":{"port":5433}}' } },
      });
    const client = new ApolloClient(
      loadBootstrapConfig({ APOLLO_NAMESPACES: 'application, override.json' }),
    );

    await expect(client.prepare()).resolves.toEqual({
      database: { host: 'db', port: 5433 },
    });

    get.mockReset().mockResolvedValue({
      status: 200,
      data: { configurations: { content: '- not\n- an\n- object' } },
    });
    const invalid = new ApolloClient(loadBootstrapConfig({ APOLLO_NAMESPACES: 'bad.yml' }));
    await expect(invalid.prepare()).rejects.toThrow('must contain a JSON object');
    expect(() => invalid.commitPrepared({})).toThrow('No prepared Apollo snapshot');
  });

  it('normalizes each namespace before merging in declared order', async () => {
    get
      .mockReset()
      .mockResolvedValueOnce({
        status: 200,
        data: { configurations: { content: 'database:\n  poolMax: 10\n' } },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: { configurations: { content: 'common_common_common_pg:\n  poolMax: 30\n' } },
      });
    const client = new ApolloClient(
      loadBootstrapConfig({ APOLLO_NAMESPACES: 'low.yml,high.yml' }),
      { normalizeDocument: normalizeApplicationConfigInput },
    );

    await expect(client.prepare()).resolves.toEqual({ database: { poolMax: 30 } });
  });

  it('round-trips raw documents and the consumed config in an identity-bound cache', async () => {
    const cacheDirectory = await mkdtemp(join(tmpdir(), 'apollo-client-'));
    get.mockResolvedValue({
      status: 200,
      data: {
        configurations: {
          content: 'app:\n  port: 3100\ncommon_pg:\n  poolMax: 30\n',
        },
        releaseKey: 'v1',
      },
    });
    const bootstrap = loadBootstrapConfig({
      APOLLO_CACHE_DIR: cacheDirectory,
      APOLLO_NAMESPACES: 'application.yml',
    });
    const options = {
      normalizeDocument: normalizeApplicationConfigInput,
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
    };
    const client = new ApolloClient(bootstrap, options);

    expect(await client.loadCache()).toBeNull();
    const candidate = await client.prepare();
    const resolved = parseApplicationConfig(candidate);
    client.commitPrepared(resolved);
    await client.saveCache();

    const cachedClient = new ApolloClient(bootstrap, options);
    const cached = await cachedClient.loadCache();
    expect(cached).toEqual(resolved);
    expect(parseApplicationConfig(cached!)).toEqual(resolved);
    await expect(
      new ApolloClient(bootstrap, {
        ...options,
        schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION + 1,
      }).loadCache(),
    ).resolves.toBeNull();

    const [cacheFile] = await readdir(cacheDirectory);
    const cachePath = join(cacheDirectory, cacheFile!);
    const envelope = JSON.parse(await readFile(cachePath, 'utf8')) as {
      payload: {
        documents: Record<string, unknown>;
        resolvedConfig: Record<string, unknown>;
        savedAt: string;
        schemaVersion: number;
        version: number;
      };
    };
    expect(envelope.payload).toMatchObject({
      documents: { 'application.yml': { common_pg: { poolMax: 30 } } },
      resolvedConfig: resolved,
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
      version: 2,
    });
    envelope.payload.savedAt = new Date(0).toISOString();
    await writeFile(cachePath, JSON.stringify(envelope));
    await expect(new ApolloClient(bootstrap, options).loadCache()).resolves.toBeNull();

    await rm(cacheDirectory, { recursive: true });
  });

  it('long-polls notifications and stops cleanly', async () => {
    get.mockResolvedValueOnce({
      status: 200,
      data: [{ namespaceName: 'application', notificationId: 10 }],
    });
    const client = new ApolloClient(loadBootstrapConfig({ APOLLO_LONG_POLL_ENABLED: 'true' }));
    const changed = jest.fn(async () => client.stopWatching());
    const failed = jest.fn();

    client.startWatching(changed, failed);
    await new Promise((resolve) => setImmediate(resolve));

    expect(changed).toHaveBeenCalledWith(['application']);
    expect(failed).not.toHaveBeenCalled();
    expect(client.watching).toBe(false);
  });

  it('uses release keys, notification messages, IP and label on incremental refresh', async () => {
    get
      .mockResolvedValueOnce({
        status: 200,
        data: { configurations: { 'app.port': '3000' }, releaseKey: 'release-1' },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: [{ namespaceName: 'application', notificationId: 7 }],
      });
    const client = new ApolloClient(
      loadBootstrapConfig({ APOLLO_CLIENT_IP: '10.0.0.8', APOLLO_LABEL: 'gray' }),
    );
    await client.prepare();
    client.commitPrepared({ app: { port: 3000 } });
    client.startWatching(async () => client.stopWatching(), jest.fn());
    await new Promise((resolve) => setImmediate(resolve));

    get.mockResolvedValueOnce({ status: 304, data: undefined });
    await expect(client.prepare(['application'])).resolves.toEqual({ app: { port: '3000' } });
    client.commitPrepared({ app: { port: 3000 } });
    const incrementalPath = get.mock.calls.at(-1)?.[0] as string;
    expect(incrementalPath).toContain('releaseKey=release-1');
    expect(incrementalPath).toContain('messages=');
    expect(incrementalPath).toContain('ip=10.0.0.8');
    expect(incrementalPath).toContain('label=gray');
    await expect(client.prepare(['unknown'])).resolves.toEqual({ app: { port: '3000' } });
  });

  it('rejects missing initial values, malformed responses and unsupported formats', async () => {
    get.mockResolvedValueOnce({ status: 304, data: undefined });
    await expect(new ApolloClient(loadBootstrapConfig({})).prepare()).rejects.toThrow(
      'no initial value',
    );

    get.mockResolvedValueOnce({ status: 200, data: null });
    await expect(new ApolloClient(loadBootstrapConfig({})).prepare()).rejects.toThrow(
      'invalid response',
    );

    get.mockResolvedValueOnce({ status: 200, data: { configurations: {} } });
    await expect(
      new ApolloClient(loadBootstrapConfig({ APOLLO_NAMESPACES: 'missing.yml' })).prepare(),
    ).rejects.toThrow('has no YAML content');

    get.mockResolvedValueOnce({ status: 200, data: { configurations: { content: 'text' } } });
    await expect(
      new ApolloClient(loadBootstrapConfig({ APOLLO_NAMESPACES: 'unsupported.txt' })).prepare(),
    ).rejects.toThrow('Unsupported application configuration namespace format');

    await expect(new ApolloClient(loadBootstrapConfig({})).saveCache()).rejects.toThrow(
      'incomplete Apollo snapshot',
    );
  });

  it('handles empty YAML and JSON documents', async () => {
    get
      .mockResolvedValueOnce({ status: 200, data: { configurations: { content: '  ' } } })
      .mockResolvedValueOnce({ status: 200, data: { configurations: { content: '' } } });
    const client = new ApolloClient(loadBootstrapConfig({ APOLLO_NAMESPACES: 'one.yml,two.json' }));
    await expect(client.prepare()).resolves.toEqual({});
  });

  it('retries poll failures and honors disabled or duplicate watchers', async () => {
    const disabled = new ApolloClient(loadBootstrapConfig({ APOLLO_LONG_POLL_ENABLED: 'false' }));
    disabled.startWatching(jest.fn(), jest.fn());
    expect(disabled.watching).toBe(false);

    get.mockRejectedValueOnce(new Error('network down'));
    const client = new ApolloClient(loadBootstrapConfig({ APOLLO_RETRY_MIN_DELAY_MS: '100' }));
    const failed = jest.fn(() => client.stopWatching());
    client.startWatching(jest.fn(), failed);
    client.startWatching(jest.fn(), failed);
    await new Promise((resolve) => setImmediate(resolve));

    expect(failed).toHaveBeenCalledTimes(1);
    expect(client.watching).toBe(false);
  });

  it('ignores 304 and unrelated notifications before publishing a configured change', async () => {
    get
      .mockResolvedValueOnce({ status: 304, data: undefined })
      .mockResolvedValueOnce({
        status: 200,
        data: [{ namespaceName: 'unrelated', notificationId: 1 }],
      })
      .mockResolvedValueOnce({
        status: 200,
        data: [{ namespaceName: 'application', notificationId: 2 }],
      });
    const client = new ApolloClient(loadBootstrapConfig({}));
    const changed = jest.fn(async () => client.stopWatching());
    client.startWatching(changed, jest.fn());
    await new Promise((resolve) => setImmediate(resolve));

    expect(changed).toHaveBeenCalledWith(['application']);
  });
});
