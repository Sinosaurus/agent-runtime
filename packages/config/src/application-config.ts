import { z } from 'zod';
import {
  asConfigObject,
  deepMergeConfig,
  type ConfigObject,
  unflattenConfig,
} from './config-object';

/** schema 或归一化出现不兼容变化时递增，使旧缓存自动失效。 */
export const APPLICATION_CONFIG_SCHEMA_VERSION = 13;

const section = <T extends z.ZodRawShape>(shape: T) =>
  z.preprocess((value) => (value === undefined ? {} : value), z.strictObject(shape));

const stringBoolean = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (typeof value !== 'string') return value;

    switch (value.trim().toLowerCase()) {
      case 'true':
        return true;
      case 'false':
        return false;
      default:
        return value;
    }
  }, z.boolean().default(defaultValue));
const number = (defaultValue: number) => z.coerce.number().default(defaultValue);
const headerName = (defaultValue: string) =>
  z
    .string()
    .trim()
    .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/, 'Invalid HTTP header name')
    .default(defaultValue)
    .transform((value) => value.toLowerCase());

const redisNode = z.strictObject({
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65_535).default(6379),
});

function legacyRedisNodes(value: unknown): unknown {
  if (value === undefined) return [{ host: 'localhost', port: 6379 }];
  if (typeof value !== 'string') return value;

  return value
    .split(',')
    .map((node) => node.trim())
    .filter(Boolean)
    .map((node) => {
      const separator = node.lastIndexOf(':');
      if (separator <= 0) return { host: node, port: 6379 };
      const host = node.slice(0, separator).replace(/^\[|\]$/g, '');
      return { host, port: node.slice(separator + 1) };
    });
}

function normalizeRedisSection(value: unknown): unknown {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;

  const redis = value as Record<string, unknown>;
  // 兼容旧 properties 配置：single 模式常把 redis.nodes 发布成空字符串。
  if (redis.mode === 'single' && redis.nodes === '') return { ...redis, nodes: undefined };
  return value;
}

const commonSectionPrefix = 'common_';
const commonSectionRenames: Readonly<Record<string, string>> = {
  pg: 'database',
};

/** 移除任意连续的 common_ 前缀，同时保留真正的 section 名。 */
export function stripCommonSectionPrefixes(sectionName: string): string {
  let normalized = sectionName;
  while (normalized.startsWith(commonSectionPrefix)) {
    normalized = normalized.slice(commonSectionPrefix.length);
  }
  if (normalized.length === 0) {
    throw new Error(`Invalid common configuration section: ${sectionName}`);
  }
  return normalized;
}

function normalizeCommonSections(config: ConfigObject): ConfigObject {
  const commonSections = Object.create(null) as ConfigObject;
  const canonicalSections = Object.create(null) as ConfigObject;

  for (const [key, value] of Object.entries(config)) {
    if (!key.startsWith(commonSectionPrefix)) {
      canonicalSections[key] = value;
      continue;
    }

    const suffix = stripCommonSectionPrefixes(key);

    const renamed = commonSectionRenames[suffix];
    const target = Object.hasOwn(commonSectionRenames, suffix) && renamed ? renamed : suffix;
    const commonValue = asConfigObject(value, key);
    const existing = commonSections[target];
    commonSections[target] =
      existing === undefined
        ? commonValue
        : deepMergeConfig(asConfigObject(existing, target), commonValue);
  }

  return deepMergeConfig(commonSections, canonicalSections);
}

export function normalizeApplicationConfigInput(properties: ConfigObject): ConfigObject {
  // 先展开 properties 的点号键，再归一化公共 namespace 常见前缀。
  return normalizeCommonSections(unflattenConfig(properties));
}

const schema = z.strictObject({
  app: section({
    name: z.string().default('nova-business-service'),
    port: number(3000).pipe(z.number().int().min(1).max(65535)),
    globalPrefix: z.string().default('api'),
    trustProxy: stringBoolean(false),
  }),
  log: section({
    level: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  }),
  http: section({
    corsOrigins: z.string().default(''),
    corsCredentials: stringBoolean(true),
  }),
  auth: section({
    /** @deprecated Accepted during migration only; identity resolution no longer branches by mode. */
    mode: z.enum(['development', 'remote']).optional(),
    baseUrl: z.string().url().default('http://auth-service'),
    verifyPath: z.string().startsWith('/').default('/api/internal/v1/auth/verify'),
    timeoutMs: number(3000).pipe(z.number().int().min(100).max(60_000)),
    gatewayHeaders: section({
      userId: headerName('x-user-id'),
      username: headerName('x-user-name'),
      roles: headerName('x-user-roles'),
      tenantId: headerName('x-tenant-id'),
      organizationId: headerName('x-organization-id'),
      actorType: headerName('x-actor-type'),
    }).refine((headers) => new Set(Object.values(headers)).size === Object.keys(headers).length, {
      message: 'Gateway identity header names must be unique',
    }),
  }).transform(({ mode, ...auth }) => {
    void mode;
    return auth;
  }),
  audit: section({
    enabled: stringBoolean(false),
    baseUrl: z.string().url().default('http://audit-service'),
    eventsPath: z.string().startsWith('/').default('/api/internal/v1/audit/events'),
    timeoutMs: number(2000).pipe(z.number().int().min(100).max(60_000)),
  }),
  message: section({
    enabled: stringBoolean(false),
    baseUrl: z.string().url().default('http://message-service'),
    sendPath: z.string().startsWith('/').default('/api/internal/v1/messages'),
    timeoutMs: number(3000).pipe(z.number().int().min(100).max(60_000)),
  }),
  database: section({
    enabled: stringBoolean(true),
    url: z.string().default('postgresql://app:app@localhost:5432/app'),
    ssl: stringBoolean(false),
    poolMax: number(20).pipe(z.number().int().positive()),
    /** 单条 SQL 最长执行时间（ms），防止慢 SQL 拖垮连接池 */
    statementTimeoutMs: number(15_000).pipe(z.number().int().min(1_000).max(300_000)),
    /** 事务中空闲超时（ms），防止未提交事务长期挂起阻塞 VACUUM */
    idleInTransactionTimeoutMs: number(30_000).pipe(z.number().int().min(1_000).max(300_000)),
    /** 等锁超时（ms），防止 DDL/行锁排队引发连接池雪崩 */
    lockTimeoutMs: number(5_000).pipe(z.number().int().min(500).max(60_000)),
    /** 慢查询告警阈值（ms） */
    slowQueryMs: number(500).pipe(z.number().int().min(50).max(60_000)),
  }),
  redis: z.preprocess(
    normalizeRedisSection,
    z.strictObject({
      enabled: stringBoolean(true),
      mode: z.enum(['single', 'cluster']).default('cluster'),
      url: z.string().default('redis://localhost:6379'),
      /** Apollo YAML 原生节点数组；字符串仅用于旧 properties 配置的滚动兼容。 */
      nodes: z.preprocess(legacyRedisNodes, z.array(redisNode).min(1)),
      username: z.string().trim().min(1).optional(),
      password: z.string().min(1).optional(),
      tls: stringBoolean(false),
    }),
  ),
  minio: section({
    enabled: stringBoolean(true),
    endpoint: z.string().default('localhost'),
    port: number(9000).pipe(z.number().int().min(1).max(65535)),
    useSsl: stringBoolean(false),
    accessKey: z.string().default('minioadmin'),
    secretKey: z.string().default('minioadmin'),
    bucket: z.string().default('attachments'),
  }),
  mq: section({
    enabled: stringBoolean(false),
    /** RocketMQ 5.x gRPC Proxy 地址，与 Java 5.x 客户端共用（如 127.0.0.1:8081） */
    endpoints: z.string().trim().min(1).default('127.0.0.1:8081'),
    namespace: z.string().default(''),
    accessKey: z.string().default(''),
    secretKey: z.string().default(''),
    consumerGroup: z.string().default('nova-business-consumer'),
    defaultTopic: z.string().default('nova-business-events'),
    requestTimeoutMs: number(5_000).pipe(z.number().int().min(500).max(60_000)),
    awaitDurationMs: number(20_000).pipe(z.number().int().min(1_000).max(60_000)),
    maxMessageNum: number(16).pipe(z.number().int().min(1).max(64)),
    invisibleDurationMs: number(30_000).pipe(z.number().int().min(5_000).max(600_000)),
  }),
  llm: section({
    defaultProvider: z.enum(['deepseek', 'glm', 'gemini', 'vllm']).default('deepseek'),
    deepseek: section({
      apiKey: z.string().default(''),
      baseUrl: z.string().url().default('https://api.deepseek.com/v1'),
      chatModel: z.string().default('deepseek-chat'),
      reasoningModel: z.string().default('deepseek-reasoner'),
      timeoutMs: number(60_000).pipe(z.number().int().min(1_000).max(300_000)),
    }),
    glm: section({
      apiKey: z.string().default(''),
      baseUrl: z.string().url().default('https://open.bigmodel.cn/api/paas/v4'),
      chatModel: z.string().default('glm-4-plus'),
      visionModel: z.string().default('glm-4v-plus'),
      timeoutMs: number(60_000).pipe(z.number().int().min(1_000).max(300_000)),
    }),
    gemini: section({
      apiKey: z.string().default(''),
      baseUrl: z.string().url().default('https://generativelanguage.googleapis.com/v1beta/openai/'),
      chatModel: z.string().default('gemini-2.5-flash'),
      visionModel: z.string().default('gemini-2.5-flash'),
      timeoutMs: number(120_000).pipe(z.number().int().min(1_000).max(300_000)),
    }),
    vllm: section({
      apiKey: z.string().default('EMPTY'),
      baseUrl: z.string().url().default('http://localhost:8000/v1'),
      chatModel: z.string().default('Qwen/Qwen3-VL-8B-Instruct'),
      visionModel: z.string().default('Qwen/Qwen3-VL-8B-Instruct'),
      timeoutMs: number(120_000).pipe(z.number().int().min(1_000).max(300_000)),
    }),
  }),
  ocr: section({
    defaultProvider: z
      .enum(['pdfjs', 'http', 'mineru', 'paddleocr', 'glm-layout'])
      .default('pdfjs'),
    /** IOC 场景下默认关闭图表解读（按技术设计 v1.1 §7.13） */
    figureInterpretation: stringBoolean(false),
    http: section({
      baseUrl: z.string().url().default('http://localhost:8000'),
      parsePath: z.string().startsWith('/').default('/api/v1/document/parse'),
      apiKey: z.string().default(''),
      timeoutMs: number(120_000).pipe(z.number().int().min(1_000).max(600_000)),
    }),
    mineru: section({
      enabled: stringBoolean(false),
      baseUrl: z.string().url().default('http://localhost:8001'),
      parsePath: z.string().startsWith('/').default('/api/v1/parse'),
      apiKey: z.string().default(''),
      timeoutMs: number(180_000).pipe(z.number().int().min(1_000).max(600_000)),
    }),
    paddleocr: section({
      enabled: stringBoolean(false),
      baseUrl: z.string().url().default('http://localhost:8002'),
      parsePath: z.string().startsWith('/').default('/layout-parsing'),
      apiKey: z.string().default(''),
      timeoutMs: number(180_000).pipe(z.number().int().min(1_000).max(600_000)),
    }),
    glmLayout: section({
      enabled: stringBoolean(false),
      baseUrl: z.string().url().default('https://open.bigmodel.cn/api/paas/v4'),
      parsePath: z.string().startsWith('/').default('/layout_parsing'),
      apiKey: z.string().default(''),
      timeoutMs: number(180_000).pipe(z.number().int().min(1_000).max(600_000)),
    }),
  }),
  mcp: section({
    enabled: stringBoolean(true),
    serverName: z.string().default('nova-business-mcp-server'),
    serverVersion: z.string().default('0.1.0'),
  }),
});

export type ApplicationConfig = z.infer<typeof schema>;

export type ApplicationConfigEnvironment = 'development' | 'test' | 'production';

export interface ParseApplicationConfigOptions {
  /** Omitted for backward compatibility. Production callers must pass their runtime environment. */
  environment?: ApplicationConfigEnvironment;
}

const obviousDatabaseCredentialPairs = new Set(['app:app', 'postgres:postgres']);
const obviousMinioCredentials = new Set(['minioadmin']);
const localInfrastructureHosts = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '::']);

function normalizeInfrastructureHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
}

function hasObviousDatabaseCredentials(connectionUrl: string): boolean {
  try {
    const url = new URL(connectionUrl);
    const username = decodeURIComponent(url.username).trim().toLowerCase();
    const password = decodeURIComponent(url.password).trim().toLowerCase();
    return obviousDatabaseCredentialPairs.has(`${username}:${password}`);
  } catch {
    return false;
  }
}

function hasLocalDatabaseEndpoint(connectionUrl: string): boolean {
  try {
    return localInfrastructureHosts.has(
      normalizeInfrastructureHost(new URL(connectionUrl).hostname),
    );
  } catch {
    return false;
  }
}

function hasLocalMqEndpoint(endpoints: string): boolean {
  return endpoints
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => {
      // Handle both host:port and [ipv6]:port
      const host = entry.startsWith('[')
        ? entry.slice(1, entry.indexOf(']') > 0 ? entry.indexOf(']') : undefined)
        : entry.slice(0, entry.lastIndexOf(':') > 0 ? entry.lastIndexOf(':') : undefined);
      return localInfrastructureHosts.has(normalizeInfrastructureHost(host));
    });
}

function hasLocalRedisEndpoint(redis: ApplicationConfig['redis']): boolean {
  if (redis.mode === 'cluster') {
    return redis.nodes.some((node) =>
      localInfrastructureHosts.has(normalizeInfrastructureHost(node.host)),
    );
  }
  try {
    return localInfrastructureHosts.has(normalizeInfrastructureHost(new URL(redis.url).hostname));
  } catch {
    return false;
  }
}

/** 对已解析快照施加环境安全约束，阻止生产使用明显的本地地址和默认凭据。 */
export function validateApplicationConfigForEnvironment(
  config: ApplicationConfig,
  environment: ApplicationConfigEnvironment,
): ApplicationConfig {
  if (environment !== 'production') return config;

  const violations: string[] = [];
  if (config.database.enabled && hasObviousDatabaseCredentials(config.database.url)) {
    violations.push('database credentials must not use a known development default in production');
  }
  if (config.database.enabled && hasLocalDatabaseEndpoint(config.database.url)) {
    violations.push('database must not use a local development endpoint in production');
  }
  if (config.redis.enabled && hasLocalRedisEndpoint(config.redis)) {
    violations.push('Redis must not use a local development endpoint in production');
  }
  if (config.minio.enabled) {
    if (
      obviousMinioCredentials.has(config.minio.accessKey.trim().toLowerCase()) ||
      obviousMinioCredentials.has(config.minio.secretKey.trim().toLowerCase())
    ) {
      violations.push('MinIO credentials must not use a known development default in production');
    }
    if (localInfrastructureHosts.has(normalizeInfrastructureHost(config.minio.endpoint))) {
      violations.push('MinIO must not use a local development endpoint in production');
    }
  }
  if (config.mq.enabled && hasLocalMqEndpoint(config.mq.endpoints)) {
    violations.push('RocketMQ must not use a local development endpoint in production');
  }

  if (violations.length > 0) {
    throw new Error(`Invalid production application configuration: ${violations.join('; ')}`);
  }
  return config;
}

export function parseApplicationConfig(
  properties: ConfigObject,
  options: ParseApplicationConfigOptions = {},
): ApplicationConfig {
  const result = schema.safeParse(normalizeApplicationConfigInput(properties));
  if (!result.success) {
    throw new Error(`Invalid application configuration: ${z.prettifyError(result.error)}`);
  }
  return options.environment
    ? validateApplicationConfigForEnvironment(result.data, options.environment)
    : result.data;
}
