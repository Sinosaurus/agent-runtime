import { BadGatewayException, Injectable } from '@nestjs/common';
import { loadAgentPlatformConfig } from '../agent-platform.config';
import { ModelCatalogStore, type ModelProviderConfig } from './model-catalog.store';

export interface MergedModelItem {
  id: string;
  sources: Array<'bifrost' | 'configured'>;
  providers: string[];
}

export interface MergedModelsResponse {
  models: string[];
  items: MergedModelItem[];
  bifrostOnline: boolean;
  bifrostModels: string[];
  configuredModels: string[];
  configEnabled: boolean;
  updatedAt?: string;
}

export interface BifrostProviderSyncResult {
  total: number;
  synced: string[];
  failed: Array<{ provider: string; error: string }>;
}

function extractModelIdsFromBifrost(raw: unknown): string[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of ['models', 'data', 'items']) {
      if (Array.isArray(obj[key])) {
        arr = obj[key] as unknown[];
        break;
      }
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    const id =
      typeof item === 'string'
        ? item.trim()
        : item && typeof item === 'object'
          ? String(
              (item as Record<string, unknown>).id ??
                (item as Record<string, unknown>).name ??
                (item as Record<string, unknown>).model ??
                '',
            ).trim()
          : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

@Injectable()
export class BifrostClient {
  constructor(private readonly modelCatalog: ModelCatalogStore) {}

  private async requestJson<T>(
    pathname: string,
    init?: { method?: string; body?: unknown; timeoutMs?: number },
  ): Promise<T> {
    const { bifrostUrl, bifrostAdminToken } = loadAgentPlatformConfig();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (bifrostAdminToken) {
      headers.Authorization =
        bifrostAdminToken.startsWith('Bearer ') || bifrostAdminToken.startsWith('Basic ')
          ? bifrostAdminToken
          : `Bearer ${bifrostAdminToken}`;
    }
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 15_000);
    try {
      const res = await fetch(`${bifrostUrl}${pathname}`, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new BadGatewayException(
          `Bifrost ${init?.method ?? 'GET'} ${pathname} failed (${res.status}): ${text.slice(0, 300)}`,
        );
      }
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      throw new BadGatewayException(
        `Bifrost unreachable at ${pathname}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<{ ok: boolean; detail?: unknown }> {
    try {
      const { bifrostUrl } = loadAgentPlatformConfig();
      const res = await fetch(`${bifrostUrl}/health`, { signal: AbortSignal.timeout(4000) });
      if (res.ok) return { ok: true, detail: { status: res.status } };
      const rootRes = await fetch(`${new URL(bifrostUrl).origin}/health`, {
        signal: AbortSignal.timeout(4000),
      });
      return { ok: rootRes.ok, detail: { status: rootRes.status } };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  listProviders() {
    return this.requestJson<unknown>('/api/providers');
  }

  listModels() {
    return this.requestJson<unknown>('/api/models');
  }

  /**
   * 合并 Bifrost Gateway 实时模型与 Control Plane 配置模型（支持 .env 默认注入 + 线上热配置）。
   * 当 Bifrost 未部署或离线时自动降级返回平台配置的可用模型，不阻断页面加载。
   */
  async listMergedModels(): Promise<MergedModelsResponse> {
    let bifrostOnline = false;
    let bifrostModels: string[] = [];
    try {
      const raw = await this.listModels();
      bifrostOnline = true;
      bifrostModels = extractModelIdsFromBifrost(raw);
    } catch {
      bifrostOnline = false;
      bifrostModels = [];
    }

    const catalogConfig = this.modelCatalog.get();
    const configuredMap = this.modelCatalog.getEffectiveModelMap();
    const configuredModels = Array.from(configuredMap.keys());

    const itemMap = new Map<string, MergedModelItem>();
    for (const id of bifrostModels) {
      itemMap.set(id, {
        id,
        sources: ['bifrost'],
        providers: [],
      });
    }
    for (const [id, meta] of configuredMap.entries()) {
      const existing = itemMap.get(id);
      if (existing) {
        if (!existing.sources.includes('configured')) {
          existing.sources.push('configured');
        }
        existing.providers = Array.from(new Set([...existing.providers, ...meta.providers]));
      } else {
        itemMap.set(id, {
          id,
          sources: ['configured'],
          providers: [...meta.providers],
        });
      }
    }

    const items = Array.from(itemMap.values());
    return {
      models: items.map((i) => i.id),
      items,
      bifrostOnline,
      bifrostModels,
      configuredModels,
      configEnabled: catalogConfig.enabled,
      updatedAt: catalogConfig.updatedAt,
    };
  }

  async upsertProvider(provider: string, body: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.requestJson<unknown>(`/api/providers/${encodeURIComponent(provider)}`, {
        method: 'PUT',
        body,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('(404)')) {
        return this.requestJson<unknown>('/api/providers', {
          method: 'POST',
          body: { provider, ...body },
        });
      }
      throw error;
    }
  }

  deleteProvider(provider: string) {
    return this.requestJson<unknown>(`/api/providers/${encodeURIComponent(provider)}`, {
      method: 'DELETE',
    });
  }

  /**
   * 将平台配置的上游模型供应商批量推送同步到 Bifrost Gateway（按 provider 分组聚合 keys）。
   */
  async syncConfiguredProvidersToBifrost(
    providers?: ModelProviderConfig[],
  ): Promise<BifrostProviderSyncResult> {
    const list = providers ?? this.modelCatalog.get().providers;
    const grouped = new Map<string, ModelProviderConfig[]>();
    for (const item of list) {
      if (!item.provider.trim()) continue;
      const key = item.provider.trim();
      const existing = grouped.get(key) ?? [];
      existing.push(item);
      grouped.set(key, existing);
    }

    const synced: string[] = [];
    const failed: Array<{ provider: string; error: string }> = [];

    await Promise.all(
      Array.from(grouped.entries()).map(async ([provider, entries]) => {
        const primary = entries.find((e) => e.baseUrl) ?? entries[0];
        const payload: Record<string, unknown> = {
          keys: entries.map((e) => ({
            name: e.name,
            value: e.apiKey ?? '',
            models: e.models,
            weight: e.weight ?? 1,
            enabled: e.enabled,
          })),
        };
        if (primary?.baseUrl) {
          payload.network_config = {
            base_url: primary.baseUrl,
            default_request_timeout_in_seconds: primary.timeoutSeconds ?? 300,
            max_retries: primary.maxRetries ?? 2,
          };
        }

        try {
          await this.upsertProvider(provider, payload);
          synced.push(provider);
        } catch (error) {
          failed.push({
            provider,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );

    return {
      total: grouped.size,
      synced,
      failed,
    };
  }

  listVirtualKeys() {
    return this.requestJson<unknown>('/api/governance/virtual-keys');
  }

  createVirtualKey(body: Record<string, unknown>) {
    return this.requestJson<unknown>('/api/governance/virtual-keys', { method: 'POST', body });
  }

  deleteVirtualKey(id: string) {
    return this.requestJson<unknown>(`/api/governance/virtual-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
}
