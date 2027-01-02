import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface McpHubProxyKeyRule {
  key: string;
  allowedGroups?: string[];
  allowedServers?: string[];
  allowAll?: boolean;
}

export interface AgentPlatformConfig {
  agentRuntimeUrl: string;
  agentRuntimeApiKey: string;
  mcpHubUrl: string;
  mcpHubAdminUser: string;
  mcpHubAdminPassword: string;
  bifrostUrl: string;
  bifrostAdminToken: string;
  traceDatabaseUrl: string;
  traceDatabaseSsl: boolean;
  mcpHubProxyEnabled: boolean;
  mcpHubProxyApiKeys: string[];
  mcpHubProxyKeyRules: McpHubProxyKeyRule[];
  mcpHubProxyAllowedTargets: string[];
  mcpHubProxyTimeoutMs: number;
}

function parseCsvList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function toStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const list = val
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean);
  return list.length > 0 ? list : [];
}

function parseProxyKeyRules(raw: string | undefined): McpHubProxyKeyRule[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const rules: McpHubProxyKeyRule[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      const key = typeof obj.key === 'string' ? obj.key.trim() : '';
      if (!key) continue;
      rules.push({
        key,
        allowedGroups: toStringArray(obj.allowedGroups),
        allowedServers: toStringArray(obj.allowedServers),
        allowAll: obj.allowAll === true,
      });
    }
    return rules;
  } catch {
    return [];
  }
}

const trimSlash = (value: string): string => value.trim().replace(/\/+$/, '');

let localEnvSynced = false;
function syncLocalEnvOnce(): void {
  if (localEnvSynced || process.env.LOCAL_STANDALONE !== 'true') return;
  localEnvSynced = true;
  if (typeof process.loadEnvFile !== 'function') return;
  const candidates = [
    resolve(process.cwd(), '.env.local'),
    resolve(process.cwd(), '../../.env.local'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
        return;
      } catch {
        // ignore parse errors
      }
    }
  }
}

export function loadAgentPlatformConfig(): AgentPlatformConfig {
  syncLocalEnvOnce();
  const localHost = '127.0.0.1';
  const scheme = 'http://';
  return {
    agentRuntimeUrl: trimSlash(
      process.env.AGENT_RUNTIME_URL || `${scheme}${localHost}:8080/agent-runtime-server`,
    ),
    agentRuntimeApiKey: (process.env.AGENT_RUNTIME_API_KEY ?? '').trim(),
    mcpHubUrl: trimSlash(process.env.MCP_HUB_URL || `${scheme}${localHost}:3002/mcp-hub`),
    mcpHubAdminUser: (process.env.MCP_HUB_ADMIN_USER || 'admin').trim(),
    mcpHubAdminPassword: (process.env.MCP_HUB_ADMIN_PASSWORD ?? '').trim(),
    bifrostUrl: trimSlash(process.env.BIFROST_URL || `${scheme}${localHost}:8081`),
    bifrostAdminToken: (
      process.env.BIFROST_ADMIN_TOKEN ||
      process.env.BIFROST_API_KEY ||
      ''
    ).trim(),
    traceDatabaseUrl: (
      process.env.TRACE_DATABASE_URL ||
      process.env.DATABASE_URL ||
      ''
    ).trim(),
    traceDatabaseSsl: (process.env.TRACE_DATABASE_SSL || 'false').toLowerCase() === 'true',
    mcpHubProxyEnabled: (process.env.MCP_HUB_PROXY_ENABLED || 'true').toLowerCase() !== 'false',
    mcpHubProxyApiKeys: parseCsvList(process.env.MCP_HUB_PROXY_API_KEYS),
    mcpHubProxyKeyRules: parseProxyKeyRules(process.env.MCP_HUB_PROXY_KEY_RULES_JSON),
    mcpHubProxyAllowedTargets: parseCsvList(process.env.MCP_HUB_PROXY_ALLOWED_TARGETS),
    mcpHubProxyTimeoutMs: Math.max(
      5_000,
      Number(process.env.MCP_HUB_PROXY_TIMEOUT_MS) || 120_000,
    ),
  };
}
