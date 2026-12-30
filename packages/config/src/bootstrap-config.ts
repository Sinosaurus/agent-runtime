import { z } from 'zod';
import { isIP } from 'node:net';

const boolean = (defaultValue = false) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    AGENT_CONTROL_PLANE_STANDALONE: boolean(),
    PORT: z.coerce.number().int().min(1).max(65_535).optional(),
    APOLLO_ENABLED: boolean(),
    APOLLO_CONFIG_URL: z.string().url().default('http://apollo-configservice:8080'),
    APOLLO_APP_ID: z.string().default('microservices-api'),
    APOLLO_CLUSTER: z.string().default('default'),
    APOLLO_NAMESPACES: z.string().default('application'),
    APOLLO_ACCESS_KEY: z.string().optional(),
    APOLLO_CLIENT_IP: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .refine(
          (value) => isIP(value) !== 0,
          'APOLLO_CLIENT_IP must be a valid IPv4 or IPv6 address',
        )
        .optional(),
    ),
    APOLLO_LABEL: z.string().optional(),
    APOLLO_CACHE_DIR: z.string().default('/tmp/apollo-cache'),
    APOLLO_CACHE_MAX_AGE_MS: z.coerce.number().int().nonnegative().default(604_800_000),
    APOLLO_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(10_000),
    APOLLO_LONG_POLL_ENABLED: boolean(true),
    APOLLO_LONG_POLL_TIMEOUT_MS: z.coerce.number().int().min(65_000).default(70_000),
    APOLLO_RETRY_MIN_DELAY_MS: z.coerce.number().int().min(100).default(1_000),
    APOLLO_RETRY_MAX_DELAY_MS: z.coerce.number().int().min(1_000).default(30_000),
    APOLLO_REFRESH_INTERVAL_MS: z.coerce.number().int().min(10_000).default(300_000),
    APOLLO_STARTUP_STRATEGY: z
      .enum(['fail-fast', 'cache-fallback', 'local-fallback'])
      .default('cache-fallback'),
    OTEL_ENABLED: boolean(),
    OTEL_SERVICE_NAME: z.string().trim().min(1).optional(),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().default('http://otel-collector:4318'),
    OTEL_EXPORT_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
    OTEL_TRACE_SAMPLE_RATIO: z.coerce.number().min(0).max(1).default(0.1),
  })
  .refine(
    (value) => value.APOLLO_RETRY_MAX_DELAY_MS >= value.APOLLO_RETRY_MIN_DELAY_MS,
    'APOLLO_RETRY_MAX_DELAY_MS must be greater than or equal to APOLLO_RETRY_MIN_DELAY_MS',
  )
  .refine(
    (value) => value.APOLLO_NAMESPACES.split(',').every((namespace) => namespace.trim().length > 0),
    'APOLLO_NAMESPACES must be a comma-separated list without empty entries',
  )
  .refine(
    (value) =>
      value.NODE_ENV !== 'production' ||
      value.APOLLO_ENABLED ||
      value.AGENT_CONTROL_PLANE_STANDALONE,
    'APOLLO_ENABLED must be true in production',
  )
  .refine(
    (value) =>
      value.NODE_ENV !== 'production' ||
      value.APOLLO_STARTUP_STRATEGY !== 'local-fallback' ||
      value.AGENT_CONTROL_PLANE_STANDALONE,
    'APOLLO_STARTUP_STRATEGY cannot be local-fallback in production',
  );

export type BootstrapConfig = z.infer<typeof schema>;

export function loadBootstrapConfig(input: Record<string, unknown>): BootstrapConfig {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new Error(`Invalid Apollo bootstrap configuration: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** 仅用于本地非生产无基础设施联调模式，生产环境强制返回 false。 */
export function isLocalStandaloneMode(): boolean {
  if (process.env.AGENT_CONTROL_PLANE_STANDALONE === 'true') return true;
  return process.env.LOCAL_STANDALONE === 'true' && process.env.NODE_ENV !== 'production';
}
