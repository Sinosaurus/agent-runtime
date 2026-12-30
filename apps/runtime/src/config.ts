import { randomBytes } from 'node:crypto';
import path from 'node:path';

export type RedisMode = 'none' | 'standalone' | 'cluster' | 'sentinel';

export interface AppConfig {
  port: number;
  host: string;
  apiKeys: string[];
  maxConcurrency: number;
  maxBodyBytes: number;
  defaultTimeoutMs: number;
  interactionTimeoutMs: number;
  sseHeartbeatMs: number;
  shutdownGraceMs: number;
  workspaceTtlHours: number;
  dataDir: string;
  workspacesDir: string;
  claudeConfigDir: string;
  agentsDir: string;
  // Model & MCP gateway (Bifrost Gateway or compatible Anthropic endpoint)
  anthropicBaseUrl: string;
  anthropicAuthToken: string;
  bifrostMcpUrl: string;
  mcpGatewayUrl: string;
  mcpGatewayToken: string;
  strictMcpConfig: boolean;
  defaultModel: string;
  defaultOpusModel: string;
  defaultSonnetModel: string;
  defaultHaikuModel: string;
  defaultMaxTurns: number;
  // Redis (none for single-node; cluster/sentinel/standalone for multi-node)
  redisMode: RedisMode;
  redisUrl: string;
  redisNodes: string;
  redisUsername: string;
  redisPassword: string;
  redisTls: boolean;
  redisSentinelName: string;
  // PostgreSQL Trace 可观测性（替代 Langfuse，保留 OTel + OpenInference Agent 链路）
  traceEnabled: boolean;
  traceDatabaseUrl: string;
  traceDatabaseSsl: boolean;
  // Optional default system prompt & MCP config path (mounted via ConfigMap)
  defaultSystemPromptFile: string;
  mcpConfigFile: string;
}

function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseRedisMode(raw: string | undefined, redisUrl: string): RedisMode {
  const v = (raw || '').trim().toLowerCase();
  if (v === 'none' || v === 'standalone' || v === 'cluster' || v === 'sentinel') {
    return v;
  }
  return redisUrl ? 'standalone' : 'none';
}

const dataDir = process.env.AGENT_DATA_DIR || '/data';
const redisUrl = process.env.REDIS_URL || '';
const traceDatabaseUrl = (process.env.TRACE_DATABASE_URL || process.env.DATABASE_URL || '').trim();

export const config: AppConfig = {
  port: Number(process.env.PORT || 8080),
  host: process.env.HOST || '0.0.0.0',
  apiKeys: parseList(process.env.RUNTIME_API_KEYS),
  maxConcurrency: Number(process.env.MAX_CONCURRENCY || 8),
  maxBodyBytes: Number(process.env.MAX_BODY_BYTES || 2 * 1024 * 1024), // 2MB
  defaultTimeoutMs: Number(process.env.DEFAULT_TIMEOUT_MS || 600_000),
  interactionTimeoutMs: Number(process.env.INTERACTION_TIMEOUT_MS || 300_000),
  sseHeartbeatMs: Number(process.env.SSE_HEARTBEAT_MS || 15_000),
  shutdownGraceMs: Number(process.env.SHUTDOWN_GRACE_MS || 240_000),
  workspaceTtlHours: Number(process.env.WORKSPACE_TTL_HOURS || 24),
  dataDir,
  workspacesDir: process.env.WORKSPACES_DIR || path.join(dataDir, 'workspaces'),
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR || path.join(dataDir, 'claude-config'),
  agentsDir: process.env.AGENTS_DIR || path.join(dataDir, 'agents'),
  anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL || 'http://bifrost-llm-gateway:8080/bifrost-llm-gateway/anthropic',
  anthropicAuthToken: process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY || 'sk-bifrost-internal',
  bifrostMcpUrl: process.env.BIFROST_MCP_URL || '',
  mcpGatewayUrl: process.env.MCP_GATEWAY_URL || '',
  mcpGatewayToken: process.env.MCP_GATEWAY_TOKEN || '',
  strictMcpConfig: (process.env.STRICT_MCP_CONFIG ?? 'true').toLowerCase() === 'true',
  defaultModel: process.env.ANTHROPIC_MODEL || 'openai/Qwen3-Coder-32B',
  defaultOpusModel: process.env.ANTHROPIC_DEFAULT_OPUS_MODEL || process.env.ANTHROPIC_MODEL || 'openai/Qwen3-Coder-32B',
  defaultSonnetModel: process.env.ANTHROPIC_DEFAULT_SONNET_MODEL || process.env.ANTHROPIC_MODEL || 'openai/Qwen3-Coder-32B',
  defaultHaikuModel: process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL || process.env.ANTHROPIC_MODEL || 'openai/Qwen3-Coder-32B',
  defaultMaxTurns: Number(process.env.DEFAULT_MAX_TURNS || 20),
  redisMode: parseRedisMode(process.env.REDIS_MODE, redisUrl),
  redisUrl,
  redisNodes: process.env.REDIS_NODES || '',
  redisUsername: process.env.REDIS_USERNAME || '',
  redisPassword: process.env.REDIS_PASSWORD || '',
  redisTls: (process.env.REDIS_TLS || 'false').toLowerCase() === 'true',
  redisSentinelName: process.env.REDIS_SENTINEL_NAME || '',
  traceEnabled: (process.env.TRACE_ENABLED ?? (traceDatabaseUrl ? 'true' : 'false')).toLowerCase() === 'true',
  traceDatabaseUrl,
  traceDatabaseSsl: (process.env.TRACE_DATABASE_SSL || 'false').toLowerCase() === 'true',
  defaultSystemPromptFile: process.env.DEFAULT_SYSTEM_PROMPT_FILE || '/etc/agent-runtime/system-prompt.md',
  mcpConfigFile: process.env.MCP_CONFIG_FILE || '/etc/agent-runtime/mcp-servers.json',
};

/**
 * 构建传递给 Claude Code 子进程的白名单环境变量。
 * 安全底线：绝不透传 TRACE_DATABASE_URL / DATABASE_URL / REDIS_PASSWORD / RUNTIME_API_KEYS 等敏感密钥。
 */
export function buildSafeSubprocessEnv(options: {
  model?: string;
  anthropicAuthToken?: string;
  traceId?: string;
  sessionId?: string;
  userId?: string;
}): Record<string, string> {
  const customHeaders: string[] = [];
  if (options.traceId) {
    const cleanTraceId = options.traceId.replace(/-/g, '').toLowerCase();
    if (/^[0-9a-f]{32}$/.test(cleanTraceId)) {
      const parentSpanId = randomBytes(8).toString('hex');
      customHeaders.push(`traceparent: 00-${cleanTraceId}-${parentSpanId}-01`);
    }
  }
  if (options.sessionId) {
    customHeaders.push(`x-bf-session-id: ${options.sessionId}`);
  }
  if (options.userId) {
    customHeaders.push(`x-bf-eh-user-id: ${options.userId}`);
  }

  const env: Record<string, string> = {
    PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: process.env.HOME || '/home/agent',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    CLAUDE_CONFIG_DIR: config.claudeConfigDir,
    ANTHROPIC_BASE_URL: config.anthropicBaseUrl,
    ANTHROPIC_AUTH_TOKEN: options.anthropicAuthToken || config.anthropicAuthToken,
    ANTHROPIC_MODEL: options.model || config.defaultModel,
    ANTHROPIC_DEFAULT_OPUS_MODEL: options.model || config.defaultOpusModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: options.model || config.defaultSonnetModel,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: config.defaultHaikuModel,
    CLAUDE_CODE_SUBAGENT_MODEL: config.defaultHaikuModel,
    // 离线内网必加：禁止任何外网遥测、自动更新与错误上报
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
  };

  // 若配置了企业自签 CA 根证书，透传给 Claude Code 子进程以信任内网 HTTPS
  if (process.env.NODE_EXTRA_CA_CERTS) {
    env.NODE_EXTRA_CA_CERTS = process.env.NODE_EXTRA_CA_CERTS;
  }
  if (process.env.SSL_CERT_FILE) {
    env.SSL_CERT_FILE = process.env.SSL_CERT_FILE;
  }

  if (customHeaders.length > 0) {
    env.ANTHROPIC_CUSTOM_HEADERS = customHeaders.join('\n');
  }

  return env;
}
