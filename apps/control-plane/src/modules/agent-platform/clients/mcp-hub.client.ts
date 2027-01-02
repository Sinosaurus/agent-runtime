import { Readable } from 'node:stream';
import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { loadAgentPlatformConfig } from '../agent-platform.config';
import { McpDefaultsStore } from './mcp-defaults.store';

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let cursor = 0;
  const runNext = async (): Promise<void> => {
    if (cursor >= items.length) return;
    const idx = cursor;
    cursor += 1;
    results[idx] = await worker(items[idx] as T);
    await runNext();
  };
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => runNext());
  await Promise.all(runners);
  return results;
}

function extractMcpHubList(
  raw: unknown,
  keys: string[],
  depth = 0,
): Record<string, unknown>[] {
  if (depth > 4 || raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) {
    return raw.filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
    );
  }
  if (typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;

  for (const key of keys) {
    const val = obj[key];
    if (Array.isArray(val)) {
      return val.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
      );
    }
  }

  // 兼容 { mcpServers: { [name]: { type, url, command, ... } } } 字典结构
  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    return Object.entries(obj.mcpServers as Record<string, unknown>)
      .filter(([, cfg]) => Boolean(cfg) && typeof cfg === 'object' && !Array.isArray(cfg))
      .map(([name, cfg]) => ({
        name,
        ...(cfg as Record<string, unknown>),
      }));
  }

  // 兼容嵌套包裹结构，如 { success: true, data: { servers: [...] } } 或 { data: { mcpServers: {...} } }
  for (const nestedKey of ['data', 'result']) {
    const nested = obj[nestedKey];
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      const found = extractMcpHubList(nested, keys, depth + 1);
      if (found.length > 0) return found;
    }
  }

  return [];
}

function unwrapSingleObject(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
    return obj.data as Record<string, unknown>;
  }
  return obj;
}

function hasEndpointInfo(item: Record<string, unknown>): boolean {
  const cfg =
    item.config && typeof item.config === 'object' && !Array.isArray(item.config)
      ? (item.config as Record<string, unknown>)
      : item;
  return Boolean(
    (typeof cfg.url === 'string' && cfg.url.trim()) ||
      (typeof item.url === 'string' && item.url.trim()) ||
      (typeof cfg.command === 'string' && cfg.command.trim()) ||
      (typeof item.command === 'string' && item.command.trim()),
  );
}

function mergeServerRecord(
  runtimeItem: Record<string, unknown>,
  detailItem: Record<string, unknown> | null,
): Record<string, unknown> {
  if (!detailItem) return runtimeItem;
  const runtimeCfg =
    runtimeItem.config && typeof runtimeItem.config === 'object' && !Array.isArray(runtimeItem.config)
      ? (runtimeItem.config as Record<string, unknown>)
      : {};
  const detailCfg =
    detailItem.config && typeof detailItem.config === 'object' && !Array.isArray(detailItem.config)
      ? (detailItem.config as Record<string, unknown>)
      : detailItem;
  const mergedConfig: Record<string, unknown> = {
    ...detailCfg,
    ...runtimeCfg,
  };
  return {
    ...detailItem,
    ...runtimeItem,
    config: mergedConfig,
  };
}

@Injectable()
export class McpHubClient {
  private cachedToken?: { token: string; fetchedAt: number };
  private loginPromise: Promise<string | undefined> | null = null;

  constructor(private readonly defaultsStore: McpDefaultsStore) {}

  private async getAuthToken(forceRefresh = false): Promise<string | undefined> {
    const { mcpHubUrl, mcpHubAdminUser, mcpHubAdminPassword } = loadAgentPlatformConfig();
    if (!mcpHubAdminPassword) return undefined;

    const now = Date.now();
    if (!forceRefresh && this.cachedToken && now - this.cachedToken.fetchedAt < 30 * 60_000) {
      return this.cachedToken.token;
    }

    if (!forceRefresh && this.loginPromise) {
      return this.loginPromise;
    }

    const promise = (async () => {
      const res = await fetch(`${mcpHubUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: mcpHubAdminUser, password: mcpHubAdminPassword }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        throw new BadGatewayException(`MCPHub service login failed (${res.status})`);
      }
      const json = (await res.json()) as { token?: string; data?: { token?: string } };
      const token = json.token ?? json.data?.token;
      if (!token) {
        throw new BadGatewayException('MCPHub login response did not include a token');
      }
      this.cachedToken = { token, fetchedAt: Date.now() };
      return token;
    })().finally(() => {
      if (this.loginPromise === promise) {
        this.loginPromise = null;
      }
    });

    this.loginPromise = promise;
    return promise;
  }

  /**
   * 供对外 MCP 代理控制器复用的上游 MCPHub 鉴权头（自动复用 Token 缓存）。
   */
  async getAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
    const token = await this.getAuthToken(forceRefresh);
    if (!token) return {};
    return {
      'x-auth-token': token,
      Authorization: `Bearer ${token}`,
    };
  }

  private async requestJson<T>(
    pathname: string,
    init?: { method?: string; body?: unknown; timeoutMs?: number },
    retryAuth = true,
  ): Promise<T> {
    const { mcpHubUrl } = loadAgentPlatformConfig();
    const token = await this.getAuthToken(false);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers['x-auth-token'] = token;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (init?.body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 15_000);
    try {
      const res = await fetch(`${mcpHubUrl}${pathname}`, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      if (res.status === 401 && retryAuth) {
        this.cachedToken = undefined;
        return this.requestJson<T>(pathname, init, false);
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new BadGatewayException(
          `MCPHub ${init?.method ?? 'GET'} ${pathname} failed (${res.status}): ${text.slice(0, 300)}`,
        );
      }
      const parsed = (await res.json()) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as Record<string, unknown>).success === false
      ) {
        const obj = parsed as Record<string, unknown>;
        const reason = String(obj.message ?? obj.error ?? 'Unknown MCPHub error');
        throw new BadGatewayException(
          `MCPHub ${init?.method ?? 'GET'} ${pathname} rejected: ${reason.slice(0, 300)}`,
        );
      }
      return parsed as T;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      throw new BadGatewayException(
        `MCPHub unreachable at ${pathname}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<{ ok: boolean; detail?: unknown }> {
    try {
      const { mcpHubUrl } = loadAgentPlatformConfig();
      const res = await fetch(`${mcpHubUrl}/health`, { signal: AbortSignal.timeout(4000) });
      if (res.ok) return { ok: true, detail: { status: res.status } };
      const rootRes = await fetch(`${new URL(mcpHubUrl).origin}/health`, {
        signal: AbortSignal.timeout(4000),
      });
      return { ok: rootRes.ok, detail: { status: rootRes.status } };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async listServers(): Promise<{ data: Record<string, unknown>[]; total: number }> {
    const raw = await this.requestJson<unknown>('/api/servers');
    const items = extractMcpHubList(raw, ['allServers', 'servers', 'data', 'items']);

    // 部分 MCPHub 版本列表接口只返回运行态字段（不含 url/command/headers/env），按需限流并发补齐详情
    const enriched = await mapWithConcurrency(items, 6, async (item) => {
      if (hasEndpointInfo(item)) return item;
      const name = String(item.name ?? item.id ?? '').trim();
      if (!name) return item;
      try {
        const detailRaw = await this.requestJson<unknown>(
          `/api/servers/${encodeURIComponent(name)}`,
          { timeoutMs: 5_000 },
        );
        return mergeServerRecord(item, unwrapSingleObject(detailRaw));
      } catch {
        return item;
      }
    });

    return { data: enriched, total: enriched.length };
  }

  async getServerDetail(name: string): Promise<Record<string, unknown>> {
    const [listResult, detailResult] = await Promise.allSettled([
      this.requestJson<unknown>('/api/servers'),
      this.requestJson<unknown>(`/api/servers/${encodeURIComponent(name)}`),
    ]);

    let runtimeItem: Record<string, unknown> | null = null;
    if (listResult.status === 'fulfilled') {
      const all = extractMcpHubList(listResult.value, ['allServers', 'servers', 'data', 'items']);
      runtimeItem = all.find((s) => String(s.name ?? s.id ?? '') === name) ?? null;
    }

    const detailItem =
      detailResult.status === 'fulfilled' ? unwrapSingleObject(detailResult.value) : null;

    if (!runtimeItem && !detailItem) {
      throw new BadGatewayException(`MCP Server "${name}" not found in MCPHub`);
    }
    return mergeServerRecord(runtimeItem ?? { name }, detailItem);
  }

  reloadServer(name: string) {
    return this.requestJson<unknown>(`/api/servers/${encodeURIComponent(name)}/reload`, {
      method: 'POST',
      timeoutMs: 30_000,
    });
  }

  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<{
    ok: boolean;
    server: string;
    tool: string;
    durationMs: number;
    result?: unknown;
    error?: string;
  }> {
    const trimmedTool = toolName.trim();
    if (!trimmedTool) {
      throw new BadRequestException('toolName is required');
    }
    const startedAt = Date.now();
    try {
      const result = await this.requestJson<unknown>(
        `/api/tools/call/${encodeURIComponent(serverName)}`,
        {
          method: 'POST',
          body: {
            tool: trimmedTool,
            toolName: trimmedTool,
            arguments: args ?? {},
          },
          timeoutMs: 60_000,
        },
      );
      return {
        ok: true,
        server: serverName,
        tool: trimmedTool,
        durationMs: Date.now() - startedAt,
        result,
      };
    } catch (error) {
      return {
        ok: false,
        server: serverName,
        tool: trimmedTool,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  createServer(body: Record<string, unknown>) {
    const { skipPlatformDefaults, ...rest } = body;
    const merged = this.defaultsStore.applyDefaultsToServerPayload(rest, {
      skipDefaults: Boolean(skipPlatformDefaults),
    });
    return this.requestJson<unknown>('/api/servers', { method: 'POST', body: merged });
  }

  updateServer(name: string, body: Record<string, unknown>) {
    const { skipPlatformDefaults, ...rest } = body;
    const merged = this.defaultsStore.applyDefaultsToServerPayload(rest, {
      skipDefaults: Boolean(skipPlatformDefaults),
    });
    return this.requestJson<unknown>(`/api/servers/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: merged,
    });
  }

  async syncDefaultsToAllServers(overwriteExisting = false): Promise<{
    total: number;
    updated: string[];
    failed: Array<{ name: string; error: string }>;
  }> {
    const { data: list } = await this.listServers();

    const updated: string[] = [];
    const failed: Array<{ name: string; error: string }> = [];

    await mapWithConcurrency(list, 6, async (item) => {
      const name = String(item.name ?? item.id ?? '').trim();
      if (!name) return;
      const baseConfig =
        item.config && typeof item.config === 'object'
          ? { ...(item.config as Record<string, unknown>) }
          : {
              ...(typeof item.type === 'string' ? { type: item.type } : {}),
              ...(typeof item.url === 'string' ? { url: item.url } : {}),
              ...(typeof item.command === 'string' ? { command: item.command } : {}),
              ...(Array.isArray(item.args) ? { args: item.args } : {}),
              ...(item.env && typeof item.env === 'object' ? { env: item.env } : {}),
              ...(item.headers && typeof item.headers === 'object'
                ? { headers: item.headers }
                : {}),
              enabled: item.enabled !== false,
            };

      const merged = this.defaultsStore.applyDefaultsToServerPayload(
        { config: baseConfig },
        { overwriteExisting },
      );

      try {
        await this.requestJson<unknown>(`/api/servers/${encodeURIComponent(name)}`, {
          method: 'PUT',
          body: merged,
        });
        updated.push(name);
      } catch (error) {
        failed.push({
          name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });

    return { total: list.length, updated, failed };
  }

  deleteServer(name: string) {
    return this.requestJson<unknown>(`/api/servers/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  }

  async listGroups(): Promise<{ data: Record<string, unknown>[]; total: number }> {
    const raw = await this.requestJson<unknown>('/api/groups');
    const data = extractMcpHubList(raw, ['groups', 'data', 'items']);
    return { data, total: data.length };
  }

  createGroup(body: Record<string, unknown>) {
    return this.requestJson<unknown>('/api/groups', { method: 'POST', body });
  }

  updateGroup(id: string, body: Record<string, unknown>) {
    return this.requestJson<unknown>(`/api/groups/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body,
    });
  }

  deleteGroup(id: string) {
    return this.requestJson<unknown>(`/api/groups/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  /**
   * 透传 multipart/form-data 到 MCPHub 原生 POST /api/mcpb/upload 接口（支持 .mcpb / .dxt 离线包）。
   * 采用流式转发避免大体积离线包（含 node_modules / venv）在控制面整包缓冲占满内存。
   */
  async uploadMcpbPackage(req: Request): Promise<unknown> {
    const contentType = req.headers['content-type'];
    if (!contentType || !contentType.toLowerCase().includes('multipart/form-data')) {
      throw new BadRequestException('Expected multipart/form-data request with field "mcpbFile"');
    }

    const { mcpHubUrl } = loadAgentPlatformConfig();
    // 流式请求无法在 401 时重放，强制刷新 Token 确保上传链路有效
    const token = await this.getAuthToken(true);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': contentType,
    };
    if (typeof req.headers['content-length'] === 'string') {
      headers['Content-Length'] = req.headers['content-length'];
    }
    if (token) {
      headers['x-auth-token'] = token;
      headers.Authorization = `Bearer ${token}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    try {
      const bodyStream = Readable.toWeb(req) as unknown as RequestInit['body'];
      const res = await fetch(`${mcpHubUrl}/api/mcpb/upload`, {
        method: 'POST',
        headers,
        body: bodyStream,
        duplex: 'half',
        signal: controller.signal,
      } as RequestInit & { duplex: 'half' });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new BadGatewayException(
          `MCPHub POST /api/mcpb/upload failed (${res.status}): ${text.slice(0, 400)}`,
        );
      }
      return (await res.json()) as unknown;
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof BadRequestException) {
        throw error;
      }
      throw new BadGatewayException(
        `MCPHub package upload failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
