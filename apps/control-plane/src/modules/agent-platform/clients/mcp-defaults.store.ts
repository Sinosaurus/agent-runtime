import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';

export interface McpDefaultsConfig {
  /** 是否在创建/更新 MCP Server 时自动注入平台级默认参数 */
  enabled: boolean;
  /** 注入到 stdio / 离线安装包 MCP Server 的默认环境变量（如 HOST、TOKEN 等） */
  defaultEnv: Record<string, string>;
  /** 注入到 streamable-http / sse MCP Server 的默认请求头（如 Authorization、X-Host 等） */
  defaultHeaders: Record<string, string>;
  updatedAt?: string;
}

function parseJsonStringRecord(raw: string | undefined): Record<string, string> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeStringRecord(parsed);
  } catch {
    return {};
  }
}

export function sanitizeStringRecord(input: unknown): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    if (v === undefined || v === null) continue;
    result[key] = String(v);
  }
  return result;
}

@Injectable()
export class McpDefaultsStore {
  private readonly filePath: string;
  private cached: McpDefaultsConfig | null = null;

  constructor() {
    const explicit = process.env.MCP_DEFAULTS_FILE?.trim();
    if (explicit) {
      this.filePath = explicit;
    } else if (process.env.SSO_SETTINGS_FILE?.trim()) {
      this.filePath = resolve(dirname(process.env.SSO_SETTINGS_FILE.trim()), 'mcp-defaults.json');
    } else {
      this.filePath = resolve(process.cwd(), '.data/mcp-defaults.json');
    }
  }

  private loadFromEnvSeed(): McpDefaultsConfig {
    return {
      enabled: (process.env.MCP_DEFAULTS_ENABLED ?? 'true').toLowerCase() !== 'false',
      defaultEnv: parseJsonStringRecord(process.env.MCP_DEFAULT_ENV_JSON),
      defaultHeaders: parseJsonStringRecord(process.env.MCP_DEFAULT_HEADERS_JSON),
    };
  }

  get(): McpDefaultsConfig {
    if (this.cached) return this.cached;
    if (existsSync(this.filePath)) {
      try {
        const raw = readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<McpDefaultsConfig>;
        this.cached = {
          enabled: parsed.enabled !== false,
          defaultEnv: sanitizeStringRecord(parsed.defaultEnv),
          defaultHeaders: sanitizeStringRecord(parsed.defaultHeaders),
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
        };
        return this.cached;
      } catch {
        // 文件损坏时回退环境变量种子
      }
    }
    this.cached = this.loadFromEnvSeed();
    return this.cached;
  }

  save(input: Partial<McpDefaultsConfig>): McpDefaultsConfig {
    const current = this.get();
    const next: McpDefaultsConfig = {
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
      defaultEnv:
        input.defaultEnv !== undefined
          ? sanitizeStringRecord(input.defaultEnv)
          : current.defaultEnv,
      defaultHeaders:
        input.defaultHeaders !== undefined
          ? sanitizeStringRecord(input.defaultHeaders)
          : current.defaultHeaders,
      updatedAt: new Date().toISOString(),
    };
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(next, null, 2), 'utf8');
    this.cached = next;
    return next;
  }

  /**
   * 将平台级默认 env / headers 合并进 MCPHub Server 请求体（单 Server 显式配置的同名键优先）。
   */
  applyDefaultsToServerPayload(
    payload: Record<string, unknown>,
    options?: { overwriteExisting?: boolean; skipDefaults?: boolean },
  ): Record<string, unknown> {
    if (options?.skipDefaults) return payload;
    const defaults = this.get();
    if (!defaults.enabled) return payload;

    const hasNestedConfig =
      payload.config !== undefined &&
      payload.config !== null &&
      typeof payload.config === 'object' &&
      !Array.isArray(payload.config);

    const target = hasNestedConfig
      ? { ...(payload.config as Record<string, unknown>) }
      : { ...payload };

    const inferredType =
      typeof target.type === 'string'
        ? target.type
        : typeof target.command === 'string'
          ? 'stdio'
          : typeof target.url === 'string'
            ? 'streamable-http'
            : undefined;

    if (inferredType === 'stdio' && Object.keys(defaults.defaultEnv).length > 0) {
      const existingEnv = sanitizeStringRecord(target.env);
      target.env = options?.overwriteExisting
        ? { ...existingEnv, ...defaults.defaultEnv }
        : { ...defaults.defaultEnv, ...existingEnv };
    } else if (
      (inferredType === 'streamable-http' || inferredType === 'sse') &&
      Object.keys(defaults.defaultHeaders).length > 0
    ) {
      const existingHeaders = sanitizeStringRecord(target.headers);
      target.headers = options?.overwriteExisting
        ? { ...existingHeaders, ...defaults.defaultHeaders }
        : { ...defaults.defaultHeaders, ...existingHeaders };
    }

    if (hasNestedConfig) {
      return { ...payload, config: target };
    }
    return target;
  }
}
