import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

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
  };
}
