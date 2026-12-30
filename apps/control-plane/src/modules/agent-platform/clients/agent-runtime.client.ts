import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import {
  BadGatewayException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Response } from 'express';
import { loadAgentPlatformConfig } from '../agent-platform.config';

export interface RuntimeActorContext {
  userId: string;
  roles?: string[];
  tenantId?: string;
}

@Injectable()
export class AgentRuntimeClient {
  private get baseUrl(): string {
    return loadAgentPlatformConfig().agentRuntimeUrl;
  }

  private buildHeaders(
    extra?: Record<string, string>,
    actor?: RuntimeActorContext,
  ): Record<string, string> {
    const { agentRuntimeApiKey } = loadAgentPlatformConfig();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...extra,
    };
    if (agentRuntimeApiKey) {
      headers.Authorization = `Bearer ${agentRuntimeApiKey}`;
    }
    if (actor) {
      headers['x-user-id'] = actor.userId;
      if (actor.roles?.length) {
        headers['x-user-roles'] = actor.roles.join(',');
      }
      if (actor.tenantId) {
        headers['x-tenant-id'] = actor.tenantId;
      }
    }
    return headers;
  }

  private async requestJson<T>(
    pathname: string,
    init?: { method?: string; body?: unknown; timeoutMs?: number; actor?: RuntimeActorContext },
  ): Promise<T> {
    const url = `${this.baseUrl}${pathname}`;
    const headers = this.buildHeaders(
      init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      init?.actor,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init?.timeoutMs ?? 20_000);
    try {
      const res = await fetch(url, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        if (res.status === 403) {
          throw new ForbiddenException(text.slice(0, 300) || 'Forbidden');
        }
        if (res.status === 404) {
          throw new NotFoundException(text.slice(0, 300) || 'Not found');
        }
        throw new BadGatewayException(
          `agent-runtime ${init?.method ?? 'GET'} ${pathname} failed (${res.status}): ${text.slice(0, 300)}`,
        );
      }
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    } catch (error) {
      if (
        error instanceof BadGatewayException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      ) {
        throw error;
      }
      throw new BadGatewayException(
        `agent-runtime unreachable at ${pathname}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth(): Promise<{ ok: boolean; detail?: unknown }> {
    try {
      const detail = await this.requestJson<unknown>('/healthz', { timeoutMs: 4000 });
      return { ok: true, detail };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  getCapabilities() {
    return this.requestJson<Record<string, unknown>>('/v1/capabilities');
  }

  listAgents() {
    return this.requestJson<{ agents: Record<string, unknown>[] }>('/v1/agents');
  }

  getAgent(agentId: string) {
    return this.requestJson<Record<string, unknown>>(
      `/v1/agents/${encodeURIComponent(agentId)}`,
    );
  }

  upsertAgent(agentId: string, body: Record<string, unknown>) {
    return this.requestJson<Record<string, unknown>>(
      `/v1/agents/${encodeURIComponent(agentId)}`,
      { method: 'PUT', body },
    );
  }

  deleteAgent(agentId: string) {
    return this.requestJson<{ ok: boolean }>(`/v1/agents/${encodeURIComponent(agentId)}`, {
      method: 'DELETE',
    });
  }

  listSkills() {
    return this.requestJson<{ skills: Record<string, unknown>[] }>('/v1/skills');
  }

  getSkill(name: string) {
    return this.requestJson<Record<string, unknown>>(`/v1/skills/${encodeURIComponent(name)}`);
  }

  upsertSkill(name: string, content: string) {
    return this.requestJson<Record<string, unknown>>(`/v1/skills/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: { content },
    });
  }

  deleteSkill(name: string) {
    return this.requestJson<{ ok: boolean }>(`/v1/skills/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
  }

  createSession(body: Record<string, unknown>, actor?: RuntimeActorContext) {
    return this.requestJson<Record<string, unknown>>('/v1/sessions', {
      method: 'POST',
      body,
      actor,
    });
  }

  getSession(sessionId: string, actor?: RuntimeActorContext) {
    return this.requestJson<Record<string, unknown>>(
      `/v1/sessions/${encodeURIComponent(sessionId)}`,
      { actor },
    );
  }

  deleteSession(sessionId: string, actor?: RuntimeActorContext) {
    return this.requestJson<{ ok: boolean }>(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      actor,
    });
  }

  submitInteraction(
    sessionId: string,
    interactionId: string,
    body: Record<string, unknown>,
    actor?: RuntimeActorContext,
  ) {
    return this.requestJson<Record<string, unknown>>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`,
      { method: 'POST', body, actor },
    );
  }

  /**
   * 透明代理 AG-UI SSE 流（POST /v1/agui）到前端浏览器。
   */
  async proxyAgUiStream(
    body: Record<string, unknown>,
    res: Response,
    actor?: RuntimeActorContext,
  ): Promise<void> {
    const url = `${this.baseUrl}/v1/agui`;
    const upstream = await fetch(url, {
      method: 'POST',
      headers: this.buildHeaders(
        {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        actor,
      ),
      body: JSON.stringify(body),
    });

    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text().catch(() => '');
      res.status(upstream.status || 502).json({
        message: `agent-runtime SSE failed (${upstream.status}): ${text.slice(0, 300)}`,
      });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
    const onClose = () => {
      nodeStream.destroy();
    };
    res.on('close', onClose);

    try {
      await pipeline(nodeStream, res);
    } catch {
      // 客户端主动断开连接时忽略中止错误
    } finally {
      res.off('close', onClose);
      if (!res.writableEnded) res.end();
    }
  }
}
