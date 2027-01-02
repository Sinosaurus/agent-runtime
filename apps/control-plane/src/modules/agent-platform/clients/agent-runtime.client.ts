import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { loadAgentPlatformConfig } from '../agent-platform.config';

const SKILL_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const SAFE_SKILL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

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

  getSkillFile(name: string, filePath: string) {
    return this.requestJson<Record<string, unknown>>(
      `/v1/skills/${encodeURIComponent(name)}/file?path=${encodeURIComponent(filePath)}`,
    );
  }

  upsertSkillFile(name: string, filePath: string, content: string) {
    return this.requestJson<Record<string, unknown>>(
      `/v1/skills/${encodeURIComponent(name)}/file`,
      {
        method: 'PUT',
        body: { path: filePath, content },
      },
    );
  }

  deleteSkillFile(name: string, filePath: string) {
    return this.requestJson<{ deleted: boolean; path: string }>(
      `/v1/skills/${encodeURIComponent(name)}/file?path=${encodeURIComponent(filePath)}`,
      { method: 'DELETE' },
    );
  }

  /**
   * 透传 multipart/form-data 到 Runtime POST /v1/skills/import（支持 .zip 目录包或单文件 .md）。
   */
  async importSkillPackage(req: Request): Promise<unknown> {
    const contentType = req.headers['content-type'];
    if (!contentType || !contentType.toLowerCase().includes('multipart/form-data')) {
      throw new BadRequestException('Expected multipart/form-data request with field "file"');
    }

    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
      const len = Number(contentLengthHeader);
      if (Number.isFinite(len) && len > SKILL_IMPORT_MAX_BYTES) {
        throw new PayloadTooLargeException(
          `Skill package exceeds limit (${SKILL_IMPORT_MAX_BYTES} bytes)`,
        );
      }
    }

    const headers = this.buildHeaders({
      'Content-Type': contentType,
      ...(typeof contentLengthHeader === 'string'
        ? { 'Content-Length': contentLengthHeader }
        : {}),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    try {
      const bodyStream = Readable.toWeb(req) as unknown as RequestInit['body'];
      const res = await fetch(`${this.baseUrl}/v1/skills/import`, {
        method: 'POST',
        headers,
        body: bodyStream,
        duplex: 'half',
        signal: controller.signal,
      } as RequestInit & { duplex: 'half' });

      const text = await res.text().catch(() => '');
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = undefined;
      }

      if (!res.ok) {
        const msg =
          parsed && typeof parsed === 'object' && 'error' in parsed
            ? String((parsed as { error: unknown }).error)
            : text.slice(0, 300) || `Skill import failed (${res.status})`;
        if (res.status === 409) {
          throw new ConflictException(
            parsed && typeof parsed === 'object' ? parsed : { message: msg, code: 'SKILL_EXISTS' },
          );
        }
        if (res.status === 413) {
          throw new PayloadTooLargeException(msg);
        }
        if (res.status === 400) {
          throw new BadRequestException(msg);
        }
        throw new BadGatewayException(msg);
      }
      return parsed;
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ConflictException ||
        error instanceof PayloadTooLargeException ||
        error instanceof BadGatewayException
      ) {
        throw error;
      }
      throw new BadGatewayException(
        `Skill package import failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 代理下载 Skill .zip 归档包到前端浏览器。
   */
  async exportSkillZip(name: string, res: Response): Promise<void> {
    if (!SAFE_SKILL_NAME_RE.test(name)) {
      throw new BadRequestException('Invalid skill name');
    }

    const url = `${this.baseUrl}/v1/skills/${encodeURIComponent(name)}/export`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', onClose);

    try {
      const upstream = await fetch(url, {
        method: 'GET',
        headers: this.buildHeaders({ Accept: 'application/zip' }),
        signal: controller.signal,
      });

      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => '');
        if (upstream.status === 404) {
          throw new NotFoundException(text.slice(0, 300) || 'Skill not found');
        }
        if (upstream.status === 400) {
          throw new BadRequestException(text.slice(0, 300) || 'Invalid skill name');
        }
        throw new BadGatewayException(
          `agent-runtime export failed (${upstream.status}): ${text.slice(0, 300)}`,
        );
      }

      res.status(200);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        upstream.headers.get('content-disposition') || `attachment; filename="${name}.zip"`,
      );
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);

      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
      try {
        await pipeline(nodeStream, res);
      } catch {
        // 客户端中止下载时忽略
      } finally {
        if (!res.writableEnded) res.end();
      }
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof BadGatewayException
      ) {
        throw error;
      }
      if (!res.headersSent) {
        throw new BadGatewayException(
          `agent-runtime export failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
    }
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
