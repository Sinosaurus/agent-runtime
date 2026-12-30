import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { loadAgentPlatformConfig } from '../agent-platform.config';

export interface ModelProviderConfig {
  /** Bifrost provider 标识，如 openai / anthropic / deepseek / ollama / vllm 或自定义名 */
  provider: string;
  /** Key 名称标识，例如 deepseek-default */
  name: string;
  /** 上游兼容接口 Base URL（可选，如 https://api.deepseek.com 或内网 vLLM 地址） */
  baseUrl?: string;
  /** API Key 明文或 Bifrost 环境变量引用（如 env.DEEPSEEK_API_KEY） */
  apiKey?: string;
  /** 该供应商下暴露的可用模型列表 */
  models: string[];
  /** 路由权重，默认 1 */
  weight?: number;
  /** 请求超时（秒），默认 300 */
  timeoutSeconds?: number;
  /** 最大重试次数，默认 2 */
  maxRetries?: number;
  /** 是否启用 */
  enabled: boolean;
}

export interface ModelCatalogConfig {
  /** 是否启用平台级自定义模型配置（合并到可用模型列表） */
  enabled: boolean;
  /** 直接配置的可用模型名列表 */
  models: string[];
  /** 上游模型供应商配置（可同步推送到 Bifrost Gateway） */
  providers: ModelProviderConfig[];
  updatedAt?: string;
}

export function sanitizeModelList(input: unknown): string[] {
  const rawList: string[] = [];
  if (typeof input === 'string') {
    rawList.push(...input.split(/[\n,;]+/));
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') {
        rawList.push(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const id = obj.id ?? obj.name ?? obj.model;
        if (typeof id === 'string') rawList.push(id);
      }
    }
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawList) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function sanitizeProviders(input: unknown): ModelProviderConfig[] {
  if (!Array.isArray(input)) return [];
  const result: ModelProviderConfig[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const provider = typeof obj.provider === 'string' ? obj.provider.trim() : '';
    if (!provider) continue;
    const name =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim()
        : `${provider}-default`;
    const baseUrl =
      typeof obj.baseUrl === 'string' && obj.baseUrl.trim()
        ? obj.baseUrl.trim().replace(/\/+$/, '')
        : undefined;
    const apiKey =
      typeof obj.apiKey === 'string' && obj.apiKey.trim() ? obj.apiKey.trim() : undefined;
    const models = sanitizeModelList(obj.models);
    const weight =
      typeof obj.weight === 'number' && Number.isFinite(obj.weight) && obj.weight > 0
        ? obj.weight
        : 1;
    const timeoutSeconds =
      typeof obj.timeoutSeconds === 'number' &&
      Number.isFinite(obj.timeoutSeconds) &&
      obj.timeoutSeconds > 0
        ? Math.floor(obj.timeoutSeconds)
        : 300;
    const maxRetries =
      typeof obj.maxRetries === 'number' &&
      Number.isFinite(obj.maxRetries) &&
      obj.maxRetries >= 0
        ? Math.floor(obj.maxRetries)
        : 2;

    result.push({
      provider,
      name,
      baseUrl,
      apiKey,
      models,
      weight,
      timeoutSeconds,
      maxRetries,
      enabled: obj.enabled !== false,
    });
  }
  return result;
}

function parseProvidersJson(raw: string | undefined): ModelProviderConfig[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return sanitizeProviders(parsed);
  } catch {
    return [];
  }
}

@Injectable()
export class ModelCatalogStore {
  private readonly filePath: string;
  private cached: ModelCatalogConfig | null = null;

  constructor() {
    loadAgentPlatformConfig();
    const explicit = process.env.MODEL_CATALOG_FILE?.trim();
    if (explicit) {
      this.filePath = explicit;
    } else if (process.env.SSO_SETTINGS_FILE?.trim()) {
      this.filePath = resolve(dirname(process.env.SSO_SETTINGS_FILE.trim()), 'model-catalog.json');
    } else {
      this.filePath = resolve(process.cwd(), '.data/model-catalog.json');
    }
  }

  getEnvSeed(): ModelCatalogConfig {
    loadAgentPlatformConfig();
    const enabled = (process.env.BIFROST_MODELS_CONFIG_ENABLED ?? 'true').toLowerCase() !== 'false';
    const models = sanitizeModelList(process.env.BIFROST_DEFAULT_MODELS ?? '');
    const providers = parseProvidersJson(process.env.BIFROST_DEFAULT_PROVIDERS_JSON);
    return {
      enabled,
      models,
      providers,
    };
  }

  hasPersistedOverride(): boolean {
    return existsSync(this.filePath);
  }

  get(): ModelCatalogConfig {
    if (this.cached) return this.cached;
    if (existsSync(this.filePath)) {
      try {
        const raw = readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<ModelCatalogConfig>;
        this.cached = {
          enabled: parsed.enabled !== false,
          models: sanitizeModelList(parsed.models),
          providers: sanitizeProviders(parsed.providers),
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
        };
        return this.cached;
      } catch {
        // 文件损坏时回退环境变量种子
      }
    }
    this.cached = this.getEnvSeed();
    return this.cached;
  }

  save(input: Partial<ModelCatalogConfig>): ModelCatalogConfig {
    const current = this.get();
    const next: ModelCatalogConfig = {
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
      models: input.models !== undefined ? sanitizeModelList(input.models) : current.models,
      providers:
        input.providers !== undefined ? sanitizeProviders(input.providers) : current.providers,
      updatedAt: new Date().toISOString(),
    };
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(next, null, 2), 'utf8');
    this.cached = next;
    return next;
  }

  resetToEnvSeed(): ModelCatalogConfig {
    if (existsSync(this.filePath)) {
      try {
        unlinkSync(this.filePath);
      } catch {
        // ignore unlink errors
      }
    }
    this.cached = this.getEnvSeed();
    return this.cached;
  }

  /**
   * 汇总当前已启用的自定义模型列表及其关联供应商。
   */
  getEffectiveModelMap(): Map<string, { providers: string[] }> {
    const map = new Map<string, { providers: string[] }>();
    const cfg = this.get();
    if (!cfg.enabled) return map;

    for (const model of cfg.models) {
      if (!map.has(model)) {
        map.set(model, { providers: [] });
      }
    }
    for (const p of cfg.providers) {
      if (!p.enabled) continue;
      for (const model of p.models) {
        const entry = map.get(model) ?? { providers: [] };
        if (!entry.providers.includes(p.provider)) {
          entry.providers.push(p.provider);
        }
        map.set(model, entry);
      }
    }
    return map;
  }
}
