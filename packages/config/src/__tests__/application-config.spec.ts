import {
  normalizeApplicationConfigInput,
  parseApplicationConfig,
  stripCommonSectionPrefixes,
  validateApplicationConfigForEnvironment,
} from '../application-config';

describe('parseApplicationConfig', () => {
  it('applies schema defaults when configuration sections are absent', () => {
    const config = parseApplicationConfig({});

    expect(config.app).toEqual({
      name: 'nova-business-service',
      port: 3000,
      globalPrefix: 'api',
      trustProxy: false,
    });
    expect(config.database).toMatchObject({ enabled: true, poolMax: 20 });
    expect(config.redis).toMatchObject({
      enabled: true,
      mode: 'cluster',
      url: 'redis://localhost:6379',
      nodes: [{ host: 'localhost', port: 6379 }],
    });
    expect(config.http).toEqual({ corsOrigins: '', corsCredentials: true });
    expect(config.llm.gemini).toMatchObject({
      chatModel: 'gemini-2.5-flash',
      visionModel: 'gemini-2.5-flash',
    });
    expect(config.auth.gatewayHeaders).toEqual({
      userId: 'x-user-id',
      username: 'x-user-name',
      roles: 'x-user-roles',
      tenantId: 'x-tenant-id',
      organizationId: 'x-organization-id',
      actorType: 'x-actor-type',
    });
    expect(config.audit.enabled).toBe(false);
    expect(config.message.enabled).toBe(false);
  });

  it('parses HTTP CORS configuration', () => {
    const config = parseApplicationConfig({
      http: { corsOrigins: 'https://portal.example.com', corsCredentials: 'false' },
    });

    expect(config.http).toEqual({
      corsOrigins: 'https://portal.example.com',
      corsCredentials: false,
    });
  });

  it('parses Apollo flat keys into typed configuration', () => {
    const config = parseApplicationConfig({
      'app.port': '3100',
      'database.poolMax': '30',
      'message.enabled': 'true',
    });

    expect(config.app.port).toBe(3100);
    expect(config.database.poolMax).toBe(30);
    expect(config.message.enabled).toBe(true);
  });

  it('accepts nested YAML-derived configuration objects', () => {
    const config = parseApplicationConfig({
      app: { port: 3100 },
      database: { poolMax: 30 },
      redis: { enabled: false },
    });

    expect(config.app.port).toBe(3100);
    expect(config.database.poolMax).toBe(30);
    expect(config.redis.enabled).toBe(false);
  });

  it('maps common-prefixed YAML sections to application sections', () => {
    const config = parseApplicationConfig({
      common_pg: {
        url: 'postgresql://app:secret@postgres.internal:5432/app',
        poolMax: 20,
      },
      common_redis: {
        enabled: true,
        mode: 'cluster',
        nodes: [
          { host: 'redis-0.internal', port: 6379 },
          { host: 'redis-1.internal', port: 6380 },
        ],
      },
      common_minio: {
        endpoint: 'minio.internal',
        port: 9100,
      },
      common_message: {
        enabled: true,
      },
      database: { poolMax: 30 },
      redis: { mode: 'cluster' },
    });

    expect(config.database.url).toBe('postgresql://app:secret@postgres.internal:5432/app');
    expect(config.database.poolMax).toBe(30);
    expect(config.redis.mode).toBe('cluster');
    expect(config.redis.nodes).toEqual([
      { host: 'redis-0.internal', port: 6379 },
      { host: 'redis-1.internal', port: 6380 },
    ]);
    expect(config.minio.endpoint).toBe('minio.internal');
    expect(config.minio.port).toBe(9100);
    expect(config.message.enabled).toBe(true);
  });

  it('maps common-prefixed properties keys', () => {
    const config = parseApplicationConfig({
      'common_pg.poolMax': '25',
      'common_redis.enabled': 'false',
      'common_audit.timeoutMs': '4500',
    });

    expect(config.database.poolMax).toBe(25);
    expect(config.redis.enabled).toBe(false);
    expect(config.audit.timeoutMs).toBe(4500);
  });

  it('accepts legacy comma-separated Redis nodes during an Apollo properties migration', () => {
    const config = parseApplicationConfig({
      'redis.nodes': 'redis-0.internal:6379,redis-1.internal:6380,redis-default-port.internal',
    });

    expect(config.redis.nodes).toEqual([
      { host: 'redis-0.internal', port: 6379 },
      { host: 'redis-1.internal', port: 6380 },
      { host: 'redis-default-port.internal', port: 6379 },
    ]);
  });

  it('accepts the legacy empty nodes property only for explicit single mode', () => {
    expect(
      parseApplicationConfig({ 'redis.mode': 'single', 'redis.nodes': '' }).redis,
    ).toMatchObject({
      mode: 'single',
      nodes: [{ host: 'localhost', port: 6379 }],
    });
    expect(() => parseApplicationConfig({ 'redis.mode': 'cluster', 'redis.nodes': '' })).toThrow(
      'Invalid application configuration',
    );
  });

  it('rejects empty or malformed Redis cluster nodes before creating a client', () => {
    expect(() => parseApplicationConfig({ redis: { nodes: [] } })).toThrow(
      'Invalid application configuration',
    );
    expect(() => parseApplicationConfig({ redis: { nodes: [{ host: '', port: 6379 }] } })).toThrow(
      'Invalid application configuration',
    );
    expect(() =>
      parseApplicationConfig({ redis: { nodes: [{ host: 'redis.internal', port: 70_000 }] } }),
    ).toThrow('Invalid application configuration');
  });

  it('normalizes any number of consecutive common_ prefixes', () => {
    expect(stripCommonSectionPrefixes('common_common_common_pg')).toBe('pg');
    expect(() => stripCommonSectionPrefixes('common_common_')).toThrow(
      'Invalid common configuration section',
    );

    const config = parseApplicationConfig({
      common_common_common_pg: {
        url: 'postgresql://app:secret@postgres.internal:5432/app',
        poolMax: 25,
      },
      common_common_redis: { url: 'redis://redis.internal:6379' },
    });

    expect(config.database).toMatchObject({
      url: 'postgresql://app:secret@postgres.internal:5432/app',
      poolMax: 25,
    });
    expect(config.redis.url).toBe('redis://redis.internal:6379');
  });

  it('keeps deterministic precedence across common aliases and canonical sections', () => {
    const normalized = normalizeApplicationConfigInput({
      common_common_pg: { poolMax: 21, ssl: true },
      common_pg: { poolMax: 22 },
      database: { poolMax: 30 },
    });

    expect(normalized).toEqual({ database: { poolMax: 30, ssl: true } });
  });

  it('parses identity, audit and message service configuration', () => {
    const config = parseApplicationConfig({
      auth: {
        mode: 'remote',
        baseUrl: 'http://auth.internal',
        verifyPath: '/v1/verify',
        timeoutMs: 1200,
        gatewayHeaders: { userId: 'X-Sirius-User-Id', roles: 'X-Sirius-Roles' },
      },
      audit: { enabled: true, baseUrl: 'http://audit.internal' },
      message: { enabled: true, baseUrl: 'http://message.internal' },
    });

    expect(config.auth).toMatchObject({
      baseUrl: 'http://auth.internal',
      verifyPath: '/v1/verify',
      timeoutMs: 1200,
      gatewayHeaders: expect.objectContaining({
        userId: 'x-sirius-user-id',
        roles: 'x-sirius-roles',
      }),
    });
    expect(config.auth).not.toHaveProperty('mode');
    expect(config.audit.enabled).toBe(true);
    expect(config.message.enabled).toBe(true);
  });

  it('rejects invalid Apollo values', () => {
    expect(() => parseApplicationConfig({ 'app.port': '70000' })).toThrow(
      'Invalid application configuration',
    );
  });

  it('rejects invalid boolean strings instead of treating them as false', () => {
    expect(() => parseApplicationConfig({ 'database.ssl': 'treu' })).toThrow(
      'Invalid application configuration',
    );
  });

  it('rejects unknown top-level and section keys instead of silently dropping typos', () => {
    expect(() => parseApplicationConfig({ databse: { poolMax: 30 } })).toThrow(
      /Unrecognized key.*databse/s,
    );
    expect(() => parseApplicationConfig({ database: { poolMxa: 30 } })).toThrow(
      /Unrecognized key.*poolMxa/s,
    );
    expect(() => parseApplicationConfig({ common_common_feature: { enabled: true } })).toThrow(
      /Unrecognized key.*feature/s,
    );
  });

  it('accepts and removes the legacy auth mode during a rolling Apollo migration', () => {
    expect(parseApplicationConfig({ auth: { mode: 'development' } }).auth).not.toHaveProperty(
      'mode',
    );
    expect(
      parseApplicationConfig(
        {
          auth: { mode: 'remote' },
          database: { enabled: false },
          redis: { enabled: false },
          minio: { enabled: false },
        },
        { environment: 'production' },
      ).auth,
    ).not.toHaveProperty('mode');
  });

  it('rejects duplicate gateway identity header mappings', () => {
    expect(() =>
      parseApplicationConfig({
        auth: { gatewayHeaders: { userId: 'x-identity', username: 'X-Identity' } },
      }),
    ).toThrow(/Gateway identity header names must be unique/);
  });

  it('rejects unsafe production defaults and accepts explicit production credentials', () => {
    expect(() =>
      parseApplicationConfig({ minio: { enabled: false } }, { environment: 'production' }),
    ).toThrow(/database credentials/);

    expect(() =>
      parseApplicationConfig(
        {
          database: { enabled: false },
          minio: { enabled: true },
        },
        { environment: 'production' },
      ),
    ).toThrow(/MinIO credentials/);

    const config = parseApplicationConfig(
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

    expect(validateApplicationConfigForEnvironment(config, 'production')).toBe(config);
  });

  it('rejects local database, MinIO, and RocketMQ endpoints in production', () => {
    const productionBase = {
      database: { url: 'postgresql://service:strong@postgres.internal:5432/app' },
      redis: { nodes: [{ host: 'redis.internal', port: 6379 }] },
      minio: { endpoint: 'minio.internal', accessKey: 'service-key', secretKey: 'strong-secret' },
    };

    expect(() =>
      parseApplicationConfig(
        { ...productionBase, database: { url: 'postgresql://service:strong@localhost:5432/app' } },
        { environment: 'production' },
      ),
    ).toThrow('database must not use a local development endpoint in production');

    expect(() =>
      parseApplicationConfig(
        {
          ...productionBase,
          minio: { endpoint: '127.0.0.1', accessKey: 'service-key', secretKey: 'strong-secret' },
        },
        { environment: 'production' },
      ),
    ).toThrow('MinIO must not use a local development endpoint in production');

    expect(() =>
      parseApplicationConfig(
        { ...productionBase, mq: { enabled: true, endpoints: '127.0.0.1:8081' } },
        { environment: 'production' },
      ),
    ).toThrow('RocketMQ must not use a local development endpoint in production');
  });

  it('rejects local Redis endpoints in production but accepts real cluster nodes', () => {
    const productionBase = {
      database: { url: 'postgresql://service:strong@postgres.internal:5432/app' },
      minio: { endpoint: 'minio.internal', accessKey: 'service-key', secretKey: 'strong-secret' },
    };

    expect(() =>
      parseApplicationConfig(
        { ...productionBase, redis: { mode: 'cluster', nodes: [{ host: '::1', port: 6379 }] } },
        { environment: 'production' },
      ),
    ).toThrow('Redis must not use a local development endpoint in production');
    expect(() =>
      parseApplicationConfig(
        { ...productionBase, redis: { mode: 'single', url: 'redis://localhost:6379' } },
        { environment: 'production' },
      ),
    ).toThrow('Redis must not use a local development endpoint in production');
    expect(() =>
      parseApplicationConfig(
        { ...productionBase, redis: { mode: 'single', url: 'redis://[::1]:6379' } },
        { environment: 'production' },
      ),
    ).toThrow('Redis must not use a local development endpoint in production');
    expect(
      parseApplicationConfig(
        {
          ...productionBase,
          redis: { nodes: [{ host: 'redis.internal', port: 6379 }] },
        },
        { environment: 'production' },
      ).redis.nodes,
    ).toEqual([{ host: 'redis.internal', port: 6379 }]);
  });

  it('rejects unsafe section names after removing the common prefix', () => {
    delete (Object.prototype as { polluted?: unknown }).polluted;

    expect(() =>
      parseApplicationConfig({ 'common_common_common___proto__.polluted': 'true' }),
    ).toThrow('Unsafe configuration key');
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('rejects prototype-pollution keys inside nested common sections', () => {
    const commonPg = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(commonPg, 'constructor', {
      enumerable: true,
      value: { prototype: { polluted: true } },
    });
    const input = Object.create(null) as Record<string, unknown>;
    input.common_common_pg = commonPg;

    expect(() => parseApplicationConfig(input)).toThrow('Unsafe configuration key');
    expect((Object.prototype as { polluted?: unknown }).polluted).toBeUndefined();
  });
});
