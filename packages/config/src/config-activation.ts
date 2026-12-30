import type { ApplicationConfig } from './application-config';

export type ConfigActivationMode = 'dynamic' | 'restart-required';

export interface ConfigActivationPolicy {
  mode: ConfigActivationMode;
  reason: string;
}

/**
 * Runtime contract for Apollo refresh semantics.
 * Keeping this exhaustive makes a newly added top-level configuration section fail typecheck
 * until its activation behavior is deliberately classified.
 */
export const APPLICATION_CONFIG_ACTIVATION = Object.freeze({
  app: {
    mode: 'restart-required',
    reason: 'port, global prefix and proxy behavior are applied during HTTP bootstrap',
  },
  log: {
    mode: 'restart-required',
    reason: 'the Pino logger is constructed once during module bootstrap',
  },
  http: {
    mode: 'restart-required',
    reason: 'CORS and body-parser middleware are registered during HTTP bootstrap',
  },
  auth: {
    mode: 'dynamic',
    reason: 'identity clients read the latest validated snapshot for every request',
  },
  audit: {
    mode: 'dynamic',
    reason: 'the audit client reads enablement, endpoint and timeout per event',
  },
  message: {
    mode: 'dynamic',
    reason: 'the message client reads enablement, endpoint and timeout per call',
  },
  database: {
    mode: 'restart-required',
    reason: 'TypeORM connection and pool settings are created once',
  },
  redis: {
    mode: 'restart-required',
    reason: 'Redis or Cluster connections are created once',
  },
  minio: {
    mode: 'restart-required',
    reason: 'the MinIO client and readiness bucket are created once',
  },
  mq: {
    mode: 'restart-required',
    reason: 'RocketMQ Producer and SimpleConsumer gRPC clients are initialized once at startup',
  },
  llm: {
    mode: 'dynamic',
    reason: 'the LLM router resolves DeepSeek and GLM credentials and models per invocation',
  },
  ocr: {
    mode: 'dynamic',
    reason: 'the document parser registry resolves OCR endpoints and defaults per parse run',
  },
  mcp: {
    mode: 'dynamic',
    reason: 'the stateless MCP server reads enablement and server metadata per request',
  },
} as const satisfies Record<keyof ApplicationConfig, ConfigActivationPolicy>);

export function configActivation(section: keyof ApplicationConfig): ConfigActivationPolicy {
  return APPLICATION_CONFIG_ACTIVATION[section];
}
