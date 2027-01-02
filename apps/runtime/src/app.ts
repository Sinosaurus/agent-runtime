import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { config } from './config.js';
import {
  AgentDetailSchema,
  AgentSummarySchema,
  AgUiRunRequestSchema,
  AutonomousRunRequestSchema,
  CapabilitiesResponseSchema,
  CreateSessionRequestSchema,
  ErrorResponseSchema,
  ImportSkillResponseSchema,
  SendSessionMessageRequestSchema,
  SessionResponseSchema,
  SkillDetailSchema,
  SkillFileDetailSchema,
  SkillSummarySchema,
  SubmitInteractionRequestSchema,
  SubmitInteractionResponseSchema,
  SystemPromptSchema,
  UpsertAgentRequestSchema,
  UpsertSkillFileRequestSchema,
  UpsertSkillRequestSchema,
} from './schemas/api.js';
import type { AgentExecutor } from './services/agent-executor.js';
import type { AgentsStore } from './services/agents-store.js';
import type { ConcurrencyManager } from './services/concurrency.js';
import type { InteractionHub } from './services/interaction-hub.js';
import type { SessionStore } from './services/session-store.js';
import { SkillConflictError, type CapabilitiesStore } from './services/skills-store.js';
import { logJson } from './utils/logger.js';

export interface AppDeps {
  executor: AgentExecutor;
  sessionStore: SessionStore;
  interactionHub: InteractionHub;
  concurrency: ConcurrencyManager;
  capabilities: CapabilitiesStore;
  agentsStore: AgentsStore;
}

function buildSseHeaders(extra: { requestId: string; traceId: string; runId: string }): Record<string, string> {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Request-Id': extra.requestId,
    'X-Trace-Id': extra.traceId,
    'X-Run-Id': extra.runId,
  };
}

function extractTextFromAgUiContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          return part.text;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return JSON.stringify(content ?? '');
}

export const API_PREFIX = '/agent-runtime-server';

function safeEqualKey(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function isAdminActor(rolesHeader?: string): boolean {
  if (!rolesHeader) return false;
  return rolesHeader
    .split(',')
    .some((role) => role.trim().toLowerCase() === 'admin');
}

function canAccessSession(
  sessionUserId: string | undefined,
  actorUserId: string | undefined,
  actorRolesHeader: string | undefined,
): boolean {
  if (!sessionUserId || !actorUserId) return true;
  if (isAdminActor(actorRolesHeader)) return true;
  return sessionUserId === actorUserId;
}

function hasStdioMcpServer(mcpServers: Record<string, unknown> | undefined): boolean {
  if (!mcpServers) return false;
  return Object.values(mcpServers).some((cfg) => {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return false;
    const obj = cfg as Record<string, unknown>;
    return obj.type === 'stdio' || typeof obj.command === 'string';
  });
}

function shouldEnforceAgentBoundaries(
  actorUserId: string | undefined,
  actorRolesHeader: string | undefined,
): boolean {
  return Boolean(actorUserId) && !isAdminActor(actorRolesHeader);
}

const healthHandler = (c: { json: (body: unknown) => Response }) =>
  c.json({ status: 'ok', service: 'agent-runtime-server', version: '1.1.0', redisMode: config.redisMode });

export function createApp(deps: AppDeps): OpenAPIHono {
  const app = new OpenAPIHono();

  if (config.apiKeys.length === 0) {
    logJson('warn', 'API_KEYS is empty; /v1 endpoints are running without API key auth');
  }

  // 全局请求体大小限制（Skill 包导入单独放宽至 20MB，其余接口遵循 MAX_BODY_BYTES）
  const SKILL_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
  const defaultBodyLimit = bodyLimit({
    maxSize: config.maxBodyBytes,
    onError: (c) =>
      c.json(
        { error: `Request payload exceeds limit (${config.maxBodyBytes} bytes)`, code: 'PAYLOAD_TOO_LARGE' },
        413,
      ),
  });
  const importBodyLimit = bodyLimit({
    maxSize: SKILL_IMPORT_MAX_BYTES,
    onError: (c) =>
      c.json(
        { error: `Skill package exceeds limit (${SKILL_IMPORT_MAX_BYTES} bytes)`, code: 'PAYLOAD_TOO_LARGE' },
        413,
      ),
  });
  app.use('*', async (c, next) => {
    if (c.req.path === `${API_PREFIX}/v1/skills/import`) {
      return importBodyLimit(c, next);
    }
    return defaultBodyLimit(c, next);
  });

  // 全局 Request-ID 透传 + 结构化访问日志
  app.use('*', async (c, next) => {
    const startedAt = Date.now();
    const requestId = c.req.header('x-request-id') || randomUUID();
    c.header('X-Request-Id', requestId);

    await next();

    if (
      !c.req.path.endsWith('/healthz') &&
      !c.req.path.endsWith('/readyz') &&
      !c.req.path.endsWith('/metrics')
    ) {
      logJson('info', 'http request', {
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Date.now() - startedAt,
        userId: c.req.header('x-user-id'),
        tenantId: c.req.header('x-tenant-id'),
      });
    }
  });

  // 全局异常兜底（不向外部泄露内部堆栈）
  app.onError((err, c) => {
    const requestId = c.req.header('x-request-id') || 'unknown';
    logJson('error', 'unhandled error', {
      requestId,
      method: c.req.method,
      path: c.req.path,
      error: err.message,
    });
    return c.json(
      { error: 'Internal server error', code: 'INTERNAL_ERROR' },
      500,
    );
  });

  // 可选 API Key 鉴权（保护 /agent-runtime-server/v1/* 接口，放行探针与 OpenAPI 文档）
  app.use(`${API_PREFIX}/v1/*`, async (c, next) => {
    if (config.apiKeys.length === 0) {
      return next();
    }
    const authHeader = c.req.header('authorization') || '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerKey = c.req.header('x-api-key') || '';
    const provided = bearerToken || headerKey;
    const matched = provided
      ? config.apiKeys.some((key) => safeEqualKey(provided, key))
      : false;
    if (!matched) {
      return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401);
    }
    return next();
  });

  // --- K8s Probes & Prometheus Metrics (根路径与前缀路径均支持) ---

  app.get('/healthz', healthHandler);
  app.get(`${API_PREFIX}/healthz`, healthHandler);

  const readyHandler = async (c: { json: (body: unknown, status?: 200 | 503) => Response }) => {
    if (deps.concurrency.isDraining()) {
      return c.json({ status: 'draining' }, 503);
    }
    const redisOk = await deps.interactionHub.isHealthy();
    if (!redisOk) {
      return c.json({ status: 'not_ready', reason: 'redis_unavailable' }, 503);
    }
    return c.json({
      status: 'ready',
      service: 'agent-runtime-server',
      redisMode: config.redisMode,
      metrics: deps.concurrency.snapshot(),
    });
  };
  app.get('/readyz', readyHandler);
  app.get(`${API_PREFIX}/readyz`, readyHandler);

  const metricsHandler = (c: { text: (t: string, s: 200, h: Record<string, string>) => Response }) =>
    c.text(deps.concurrency.toPrometheusText(), 200, {
      'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
    });
  app.get('/metrics', metricsHandler);
  app.get(`${API_PREFIX}/metrics`, metricsHandler);

  // --- 1. 全自动推进接口（给其他后端服务调用，返回 AG-UI SSE）---

  const autonomousRunRoute = createRoute({
    method: 'post',
    path: `${API_PREFIX}/v1/runs`,
    tags: ['Autonomous'],
    summary: '自动化推进执行（无需人工审批，返回 AG-UI SSE）',
    description:
      '适用于后端服务到服务（S2S）调用，自动放行工具执行并返回标准 AG-UI 协议 SSE 事件流。',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: AutonomousRunRequestSchema,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'AG-UI SSE 事件流 (text/event-stream)',
        content: {
          'text/event-stream': {
            schema: z.string(),
          },
        },
      },
      429: {
        description: '单 Pod 并发槽位已满或正在优雅停机',
        content: {
          'application/json': {
            schema: ErrorResponseSchema,
          },
        },
      },
    },
  });

  app.openapi(autonomousRunRoute, async (c) => {
    if (!deps.concurrency.tryAcquire()) {
      return c.json(
        { error: 'Agent runtime capacity exceeded or draining', code: 'TOO_MANY_REQUESTS' },
        429,
      );
    }

    let streamCreated = false;
    try {
      const requestId = c.req.header('x-request-id') || randomUUID();
      const body = c.req.valid('json');
      const userId = body.userId || c.req.header('x-user-id');
      const tenantId = body.tenantId || c.req.header('x-tenant-id');
      const rolesHeader = c.req.header('x-user-roles');

      const agentProfile = body.agentId
        ? await deps.agentsStore.getAgentRuntimeProfile(body.agentId)
        : null;
      if (body.agentId && !agentProfile) {
        deps.concurrency.release('failed');
        return c.json({ error: `Agent not found: ${body.agentId}`, code: 'AGENT_NOT_FOUND' }, 404) as never;
      }

      let session = body.sessionId ? await deps.sessionStore.get(body.sessionId) : null;
      if (session && !canAccessSession(session.userId, userId, rolesHeader)) {
        deps.concurrency.release('failed');
        return c.json({ error: 'Forbidden: session belongs to another user', code: 'FORBIDDEN' }, 403) as never;
      }
      if (!session) {
        session = await deps.sessionStore.create({
          sessionId: body.sessionId,
          agentId: body.agentId,
          mode: 'autonomous',
          model: body.model || agentProfile?.model,
          userId,
          tenantId,
          systemPrompt: body.systemPrompt,
          allowedTools: body.allowedTools,
          skills: body.skills,
          mcpServers: body.mcpServers,
        });
      }

      const { stream, traceId, runId } = deps.executor.createAgUiStream({
        session,
        agentProfile,
        prompt: body.prompt,
        mode: 'autonomous',
        model: body.model,
        userId,
        tenantId,
        systemPrompt: body.systemPrompt,
        allowedTools: body.allowedTools,
        skills: body.skills,
        mcpServers: body.mcpServers,
        maxTurns: body.maxTurns,
        timeoutMs: body.timeoutMs,
        requestSignal: c.req.raw.signal,
      });
      streamCreated = true;

      return new Response(stream, {
        status: 200,
        headers: buildSseHeaders({ requestId, traceId, runId }),
      }) as never;
    } catch (err) {
      if (!streamCreated) deps.concurrency.release('failed');
      throw err;
    }
  });

  // --- 2. 会话管理（给前端多轮对话 + 审批/澄清）---

  const createSessionRoute = createRoute({
    method: 'post',
    path: `${API_PREFIX}/v1/sessions`,
    tags: ['Sessions'],
    summary: '创建多轮对话会话',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: CreateSessionRequestSchema,
          },
        },
      },
    },
    responses: {
      201: {
        description: '会话创建成功',
        content: {
          'application/json': {
            schema: SessionResponseSchema,
          },
        },
      },
    },
  });

  app.openapi(createSessionRoute, async (c) => {
    const body = c.req.valid('json');
    const actorUserId = c.req.header('x-user-id');
    const rolesHeader = c.req.header('x-user-roles');
    const enforceBoundaries = shouldEnforceAgentBoundaries(actorUserId, rolesHeader);

    if (enforceBoundaries && hasStdioMcpServer(body.mcpServers)) {
      return c.json(
        { error: 'Forbidden: non-admin users cannot inject stdio MCP servers', code: 'FORBIDDEN' },
        403,
      ) as never;
    }

    const agentProfile = body.agentId
      ? await deps.agentsStore.getAgentRuntimeProfile(body.agentId)
      : null;
    if (body.agentId && !agentProfile) {
      return c.json({ error: `Agent not found: ${body.agentId}`, code: 'AGENT_NOT_FOUND' }, 404) as never;
    }
    const session = await deps.sessionStore.create({
      sessionId: body.sessionId,
      agentId: body.agentId,
      mode: enforceBoundaries
        ? agentProfile?.mode || 'interactive'
        : body.mode || agentProfile?.mode || 'interactive',
      model: body.model || agentProfile?.model,
      userId: enforceBoundaries ? actorUserId : body.userId || actorUserId,
      tenantId: body.tenantId || c.req.header('x-tenant-id'),
      systemPrompt: enforceBoundaries ? undefined : body.systemPrompt,
      allowedTools: enforceBoundaries ? undefined : body.allowedTools,
      skills: enforceBoundaries ? undefined : body.skills,
      mcpServers: enforceBoundaries ? undefined : body.mcpServers,
    });
    return c.json(
      {
        sessionId: session.sessionId,
        agentId: session.agentId,
        claudeSessionId: session.claudeSessionId,
        mode: session.mode,
        model: session.model,
        userId: session.userId,
        tenantId: session.tenantId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      },
      201,
    );
  });

  const getSessionRoute = createRoute({
    method: 'get',
    path: `${API_PREFIX}/v1/sessions/{sessionId}`,
    tags: ['Sessions'],
    summary: '查询会话详情',
    request: {
      params: z.object({
        sessionId: z.string().openapi({ param: { name: 'sessionId', in: 'path' } }),
      }),
    },
    responses: {
      200: {
        description: '会话信息',
        content: {
          'application/json': {
            schema: SessionResponseSchema,
          },
        },
      },
      404: {
        description: '会话不存在',
        content: {
          'application/json': {
            schema: ErrorResponseSchema,
          },
        },
      },
    },
  });

  app.openapi(getSessionRoute, async (c) => {
    const { sessionId } = c.req.valid('param');
    const session = await deps.sessionStore.get(sessionId);
    if (!session) {
      return c.json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' }, 404);
    }
    if (!canAccessSession(session.userId, c.req.header('x-user-id'), c.req.header('x-user-roles'))) {
      return c.json({ error: 'Forbidden: session belongs to another user', code: 'FORBIDDEN' }, 403) as never;
    }
    return c.json(
      {
        sessionId: session.sessionId,
        agentId: session.agentId,
        claudeSessionId: session.claudeSessionId,
        mode: session.mode,
        model: session.model,
        userId: session.userId,
        tenantId: session.tenantId,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      },
      200,
    );
  });

  const deleteSessionRoute = createRoute({
    method: 'delete',
    path: `${API_PREFIX}/v1/sessions/{sessionId}`,
    tags: ['Sessions'],
    summary: '删除会话并清理工作区目录',
    request: {
      params: z.object({
        sessionId: z.string().openapi({ param: { name: 'sessionId', in: 'path' } }),
      }),
    },
    responses: {
      200: {
        description: '删除成功',
        content: {
          'application/json': {
            schema: z.object({ deleted: z.boolean(), sessionId: z.string() }),
          },
        },
      },
    },
  });

  app.openapi(deleteSessionRoute, async (c) => {
    const { sessionId } = c.req.valid('param');
    const existing = await deps.sessionStore.get(sessionId);
    if (existing && !canAccessSession(existing.userId, c.req.header('x-user-id'), c.req.header('x-user-roles'))) {
      return c.json({ error: 'Forbidden: session belongs to another user', code: 'FORBIDDEN' }, 403) as never;
    }
    const deleted = await deps.sessionStore.delete(sessionId);
    return c.json({ deleted, sessionId }, 200);
  });

  // --- 3. 多轮对话消息发送（返回 AG-UI SSE，支持 HITL 挂起审批/澄清）---

  const sendMessageRoute = createRoute({
    method: 'post',
    path: `${API_PREFIX}/v1/sessions/{sessionId}/messages`,
    tags: ['Sessions'],
    summary: '在会话中发送消息（多轮对话 + AG-UI SSE + 审批/澄清）',
    description:
      '当会话模式为 interactive 且触发写操作/Bash/AskUserQuestion 时，通过 AG-UI CUSTOM 事件 (name="interaction.required") 挂起等待，前端调用交互审批接口即可在同一条 SSE 流内无缝继续执行。',
    request: {
      params: z.object({
        sessionId: z.string().openapi({ param: { name: 'sessionId', in: 'path' } }),
      }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: SendSessionMessageRequestSchema,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'AG-UI SSE 事件流 (text/event-stream)',
        content: {
          'text/event-stream': {
            schema: z.string(),
          },
        },
      },
      404: {
        description: '会话不存在',
        content: {
          'application/json': {
            schema: ErrorResponseSchema,
          },
        },
      },
      429: {
        description: '并发槽位已满',
        content: {
          'application/json': {
            schema: ErrorResponseSchema,
          },
        },
      },
    },
  });

  app.openapi(sendMessageRoute, async (c) => {
    const { sessionId } = c.req.valid('param');
    const session = await deps.sessionStore.get(sessionId);
    if (!session) {
      return c.json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' }, 404);
    }
    const actorUserId = c.req.header('x-user-id');
    const rolesHeader = c.req.header('x-user-roles');
    const enforceBoundaries = shouldEnforceAgentBoundaries(actorUserId, rolesHeader);
    if (!canAccessSession(session.userId, actorUserId, rolesHeader)) {
      return c.json({ error: 'Forbidden: session belongs to another user', code: 'FORBIDDEN' }, 403) as never;
    }

    const body = c.req.valid('json');
    if (enforceBoundaries && hasStdioMcpServer(body.mcpServers)) {
      return c.json(
        { error: 'Forbidden: non-admin users cannot inject stdio MCP servers', code: 'FORBIDDEN' },
        403,
      ) as never;
    }

    if (!deps.concurrency.tryAcquire()) {
      return c.json(
        { error: 'Agent runtime capacity exceeded or draining', code: 'TOO_MANY_REQUESTS' },
        429,
      );
    }

    let streamCreated = false;
    try {
      const requestId = c.req.header('x-request-id') || randomUUID();
      const agentProfile = session.agentId
        ? await deps.agentsStore.getAgentRuntimeProfile(session.agentId)
        : null;
      const { stream, traceId, runId } = deps.executor.createAgUiStream({
        session,
        agentProfile,
        prompt: body.prompt,
        mode: enforceBoundaries && agentProfile ? agentProfile.mode : session.mode,
        model: body.model,
        userId: session.userId || actorUserId,
        tenantId: session.tenantId || c.req.header('x-tenant-id'),
        maxTurns: enforceBoundaries ? undefined : body.maxTurns,
        timeoutMs: body.timeoutMs,
        autoApproveTools: enforceBoundaries ? undefined : body.autoApproveTools,
        skills: enforceBoundaries ? undefined : body.skills,
        mcpServers: enforceBoundaries ? undefined : body.mcpServers,
        requestSignal: c.req.raw.signal,
        enforceAgentBoundaries: enforceBoundaries,
      });
      streamCreated = true;

      return new Response(stream, {
        status: 200,
        headers: buildSseHeaders({ requestId, traceId, runId }),
      }) as never;
    } catch (err) {
      if (!streamCreated) deps.concurrency.release('failed');
      throw err;
    }
  });

  // --- 4. 前端提交工具审批 / 澄清回答（单节点内存 / 多节点企业集群 Redis Pub/Sub）---

  const submitInteractionRoute = createRoute({
    method: 'post',
    path: `${API_PREFIX}/v1/sessions/{sessionId}/interactions/{interactionId}`,
    tags: ['Interactions'],
    summary: '提交工具审批或澄清回答（支持单节点及多节点集群 Redis 跨 Pod 路由）',
    request: {
      params: z.object({
        sessionId: z.string().openapi({ param: { name: 'sessionId', in: 'path' } }),
        interactionId: z.string().openapi({ param: { name: 'interactionId', in: 'path' } }),
      }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: SubmitInteractionRequestSchema,
          },
        },
      },
    },
    responses: {
      200: {
        description: '审批结果已投递',
        content: {
          'application/json': {
            schema: SubmitInteractionResponseSchema,
          },
        },
      },
      404: {
        description: '交互不存在、已超时或 sessionId 不匹配',
        content: {
          'application/json': {
            schema: SubmitInteractionResponseSchema,
          },
        },
      },
    },
  });

  app.openapi(submitInteractionRoute, async (c) => {
    const { sessionId, interactionId } = c.req.valid('param');
    const session = await deps.sessionStore.get(sessionId);
    if (session && !canAccessSession(session.userId, c.req.header('x-user-id'), c.req.header('x-user-roles'))) {
      return c.json({ error: 'Forbidden: session belongs to another user', code: 'FORBIDDEN' }, 403) as never;
    }
    const body = c.req.valid('json');
    const result = await deps.interactionHub.submitDecision(interactionId, sessionId, {
      decision: body.decision,
      message: body.message,
      updatedInput: body.updatedInput,
      answers: body.answers,
    });

    if (!result.delivered) {
      return c.json(
        {
          ok: false,
          interactionId,
          sessionId,
          reason: result.reason,
        },
        404,
      );
    }

    return c.json(
      {
        ok: true,
        interactionId,
        sessionId,
      },
      200,
    );
  });

  // --- 5. 标准 AG-UI 协议直连入口（兼容 CopilotKit / AG-UI Client）---

  const agUiRunRoute = createRoute({
    method: 'post',
    path: `${API_PREFIX}/v1/agui`,
    tags: ['AG-UI'],
    summary: '标准 AG-UI 协议入口 (RunAgentInput -> AG-UI SSE)',
    description: '直接对接前端 AG-UI Client，按 threadId 自动复用或创建会话。',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: AgUiRunRequestSchema,
          },
        },
      },
    },
    responses: {
      200: {
        description: 'AG-UI SSE 事件流 (text/event-stream)',
        content: {
          'text/event-stream': {
            schema: z.string(),
          },
        },
      },
      400: {
        description: '缺少有效的 user 消息',
        content: {
          'application/json': {
            schema: ErrorResponseSchema,
          },
        },
      },
      429: {
        description: '并发槽位已满',
        content: {
          'application/json': {
            schema: ErrorResponseSchema,
          },
        },
      },
    },
  });

  app.openapi(agUiRunRoute, async (c) => {
    const body = c.req.valid('json');
    const lastUserMsg = body.messages.toReversed().find((m) => m.role === 'user');
    const prompt = lastUserMsg ? extractTextFromAgUiContent(lastUserMsg.content).trim() : '';
    if (!prompt) {
      return c.json({ error: 'No user message found in messages array', code: 'BAD_REQUEST' }, 400);
    }

    const props = body.forwardedProps || {};
    const headerUserId = c.req.header('x-user-id');
    const rolesHeader = c.req.header('x-user-roles');
    const enforceBoundaries = shouldEnforceAgentBoundaries(headerUserId, rolesHeader);
    if (enforceBoundaries && hasStdioMcpServer(props.mcpServers)) {
      return c.json(
        { error: 'Forbidden: non-admin users cannot inject stdio MCP servers', code: 'FORBIDDEN' },
        403,
      ) as never;
    }

    if (!deps.concurrency.tryAcquire()) {
      return c.json(
        { error: 'Agent runtime capacity exceeded or draining', code: 'TOO_MANY_REQUESTS' },
        429,
      );
    }

    let streamCreated = false;
    try {
      const requestId = c.req.header('x-request-id') || randomUUID();
      const actorUserId = enforceBoundaries ? headerUserId : props.userId || headerUserId;
      const agentProfile = props.agentId
        ? await deps.agentsStore.getAgentRuntimeProfile(props.agentId)
        : null;
      if (props.agentId && !agentProfile) {
        deps.concurrency.release('failed');
        return c.json({ error: `Agent not found: ${props.agentId}`, code: 'AGENT_NOT_FOUND' }, 404) as never;
      }
      const mode = enforceBoundaries
        ? agentProfile?.mode || 'interactive'
        : props.mode || agentProfile?.mode || 'interactive';
      let session = await deps.sessionStore.get(body.threadId);
      if (session && !canAccessSession(session.userId, actorUserId, rolesHeader)) {
        deps.concurrency.release('failed');
        return c.json({ error: 'Forbidden: session belongs to another user', code: 'FORBIDDEN' }, 403) as never;
      }
      if (!session) {
        session = await deps.sessionStore.create({
          sessionId: body.threadId,
          agentId: props.agentId,
          mode,
          model: props.model || agentProfile?.model,
          userId: actorUserId,
          tenantId: props.tenantId || c.req.header('x-tenant-id'),
          allowedTools: enforceBoundaries ? undefined : props.allowedTools,
          skills: enforceBoundaries ? undefined : props.skills,
          mcpServers: enforceBoundaries ? undefined : props.mcpServers,
        });
      }

      const { stream, traceId, runId } = deps.executor.createAgUiStream({
        session,
        agentProfile,
        prompt,
        runId: body.runId,
        mode: enforceBoundaries && agentProfile ? agentProfile.mode : mode,
        model: props.model,
        userId: actorUserId || session.userId,
        tenantId: props.tenantId || session.tenantId,
        maxTurns: enforceBoundaries ? undefined : props.maxTurns,
        allowedTools: enforceBoundaries ? undefined : props.allowedTools,
        autoApproveTools: enforceBoundaries ? undefined : props.autoApproveTools,
        skills: enforceBoundaries ? undefined : props.skills,
        mcpServers: enforceBoundaries ? undefined : props.mcpServers,
        requestSignal: c.req.raw.signal,
        enforceAgentBoundaries: enforceBoundaries,
      });
      streamCreated = true;

      return new Response(stream, {
        status: 200,
        headers: buildSseHeaders({ requestId, traceId, runId }),
      }) as never;
    } catch (err) {
      if (!streamCreated) deps.concurrency.release('failed');
      throw err;
    }
  });

  // --- 6. Skills / SystemPrompt / Capabilities 在线热管理接口（落 PVC，免重打镜像）---

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/capabilities`,
      tags: ['Management'],
      summary: '查询当前 Runtime 已加载的 Skills、MCP Servers 与网关配置',
      responses: {
        200: {
          description: '能力清单',
          content: { 'application/json': { schema: CapabilitiesResponseSchema } },
        },
      },
    }),
    async (c) => {
      const [agents, skills, mcpServers, sysPrompt] = await Promise.all([
        deps.agentsStore.listAgents(),
        deps.capabilities.listSkills(),
        deps.capabilities.getMcpServers(),
        deps.capabilities.getSystemPrompt(),
      ]);
      return c.json(
        {
          version: '1.1.0',
          defaultModel: config.defaultModel,
          gatewayBaseUrl: config.anthropicBaseUrl,
          strictMcpConfig: config.strictMcpConfig,
          agents,
          skills,
          mcpServers: Object.keys(mcpServers),
          systemPromptSource: sysPrompt.source,
        },
        200,
      );
    },
  );

  // --- 6.5 多智能体定义热管理（AGENT.md + agent.json，供统一控制台/BFF 调用）---

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/agents`,
      tags: ['Agents'],
      summary: '列出所有已配置的隔离智能体',
      responses: {
        200: {
          description: '智能体列表',
          content: { 'application/json': { schema: z.object({ agents: z.array(AgentSummarySchema) }) } },
        },
      },
    }),
    async (c) => {
      const agents = await deps.agentsStore.listAgents();
      return c.json({ agents }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/agents/{agentId}`,
      tags: ['Agents'],
      summary: '获取指定智能体详情（含 AGENT.md、Skill 白名单、MCP Group，不含明文密钥）',
      request: {
        params: z.object({ agentId: z.string().openapi({ param: { name: 'agentId', in: 'path' } }) }),
      },
      responses: {
        200: { description: '智能体详情', content: { 'application/json': { schema: AgentDetailSchema } } },
        400: { description: '非法 agentId', content: { 'application/json': { schema: ErrorResponseSchema } } },
        404: { description: '智能体不存在', content: { 'application/json': { schema: ErrorResponseSchema } } },
      },
    }),
    async (c) => {
      const { agentId } = c.req.valid('param');
      try {
        const agent = await deps.agentsStore.getAgent(agentId);
        if (!agent) return c.json({ error: 'Agent not found', code: 'AGENT_NOT_FOUND' }, 404);
        return c.json(agent, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid agentId', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: `${API_PREFIX}/v1/agents/{agentId}`,
      tags: ['Agents'],
      summary: '在线创建或更新智能体（AGENT.md + agent.json 热生效）',
      request: {
        params: z.object({ agentId: z.string().openapi({ param: { name: 'agentId', in: 'path' } }) }),
        body: {
          required: true,
          content: { 'application/json': { schema: UpsertAgentRequestSchema } },
        },
      },
      responses: {
        200: { description: '保存成功', content: { 'application/json': { schema: AgentDetailSchema } } },
        400: { description: '非法 agentId', content: { 'application/json': { schema: ErrorResponseSchema } } },
      },
    }),
    async (c) => {
      const { agentId } = c.req.valid('param');
      const body = c.req.valid('json');
      try {
        const agent = await deps.agentsStore.upsertAgent(agentId, body);
        return c.json(agent, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid agentId', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: `${API_PREFIX}/v1/agents/{agentId}`,
      tags: ['Agents'],
      summary: '删除指定智能体配置',
      request: {
        params: z.object({ agentId: z.string().openapi({ param: { name: 'agentId', in: 'path' } }) }),
      },
      responses: {
        200: {
          description: '删除结果',
          content: { 'application/json': { schema: z.object({ deleted: z.boolean(), agentId: z.string() }) } },
        },
        400: { description: '非法 agentId', content: { 'application/json': { schema: ErrorResponseSchema } } },
      },
    }),
    async (c) => {
      const { agentId } = c.req.valid('param');
      try {
        const deleted = await deps.agentsStore.deleteAgent(agentId);
        return c.json({ deleted, agentId }, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid agentId', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/skills`,
      tags: ['Skills'],
      summary: '列出所有已安装的 Skills',
      responses: {
        200: {
          description: 'Skills 列表',
          content: { 'application/json': { schema: z.object({ skills: z.array(SkillSummarySchema) }) } },
        },
      },
    }),
    async (c) => {
      const skills = await deps.capabilities.listSkills();
      return c.json({ skills }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: `${API_PREFIX}/v1/skills/import`,
      tags: ['Skills'],
      summary: '导入 Skill 离线包（支持 .zip 目录包或单文件 .md）',
      responses: {
        200: {
          description: '导入成功',
          content: { 'application/json': { schema: ImportSkillResponseSchema } },
        },
        400: {
          description: '包格式错误或校验失败',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
        409: {
          description: '同名 Skill 已存在（未传 overwrite=true）',
          content: {
            'application/json': {
              schema: ErrorResponseSchema.extend({ skillName: z.string().optional() }),
            },
          },
        },
      },
    }),
    async (c) => {
      try {
        const formData = await c.req.formData();
        const uploaded = formData.get('file');
        if (!uploaded || typeof uploaded === 'string') {
          return c.json({ error: 'Missing multipart field "file"', code: 'BAD_REQUEST' }, 400);
        }
        const rawName = formData.get('name');
        const nameOverride = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : undefined;
        const rawOverwrite = formData.get('overwrite');
        const overwrite = rawOverwrite === 'true' || rawOverwrite === '1';

        const arrayBuf = await uploaded.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);
        const result = await deps.capabilities.importSkillPackage({
          filename: uploaded.name || 'skill.zip',
          data: buffer,
          nameOverride,
          overwrite,
        });
        return c.json(result, 200);
      } catch (err) {
        if (err instanceof SkillConflictError) {
          return c.json(
            {
              error: err.message,
              code: 'SKILL_EXISTS',
              skillName: err.skillName,
            },
            409,
          );
        }
        return c.json(
          { error: err instanceof Error ? err.message : 'Failed to import skill package', code: 'BAD_REQUEST' },
          400,
        );
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/skills/{name}/export`,
      tags: ['Skills'],
      summary: '导出指定 Skill 整个目录为标准 .zip 包',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
      },
      responses: {
        200: {
          description: 'Skill ZIP 归档流',
          content: { 'application/zip': { schema: z.string() } },
        },
        400: {
          description: '非法 Skill 名称',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
        404: {
          description: 'Skill 不存在',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      try {
        const exported = await deps.capabilities.exportSkillZip(name);
        if (!exported) return c.json({ error: 'Skill not found', code: 'SKILL_NOT_FOUND' }, 404);
        return new Response(new Uint8Array(exported.buffer), {
          status: 200,
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${exported.filename}"`,
            'Content-Length': String(exported.buffer.length),
          },
        }) as never;
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid skill name', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/skills/{name}/file`,
      tags: ['Skills'],
      summary: '读取 Skill 包内的单个文件',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
        query: z.object({ path: z.string().min(1).openapi({ param: { name: 'path', in: 'query' } }) }),
      },
      responses: {
        200: {
          description: '文件内容',
          content: { 'application/json': { schema: SkillFileDetailSchema } },
        },
        400: {
          description: '非法路径或名称',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
        404: {
          description: '文件不存在',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      const { path: relPath } = c.req.valid('query');
      try {
        const file = await deps.capabilities.getSkillFile(name, relPath);
        if (!file) return c.json({ error: 'Skill file not found', code: 'FILE_NOT_FOUND' }, 404);
        return c.json(file, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid path', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: `${API_PREFIX}/v1/skills/{name}/file`,
      tags: ['Skills'],
      summary: '在线创建或更新 Skill 包内的单个文本文件（热生效）',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
        body: {
          required: true,
          content: { 'application/json': { schema: UpsertSkillFileRequestSchema } },
        },
      },
      responses: {
        200: {
          description: '保存成功',
          content: { 'application/json': { schema: SkillFileDetailSchema } },
        },
        400: {
          description: '非法路径或文件类型',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      const body = c.req.valid('json');
      try {
        const file = await deps.capabilities.upsertSkillFile(name, body.path, body.content);
        return c.json(file, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Failed to save file', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: `${API_PREFIX}/v1/skills/{name}/file`,
      tags: ['Skills'],
      summary: '删除 Skill 包内的单个辅助文件（禁止直接删除 SKILL.md）',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
        query: z.object({ path: z.string().min(1).openapi({ param: { name: 'path', in: 'query' } }) }),
      },
      responses: {
        200: {
          description: '删除结果',
          content: { 'application/json': { schema: z.object({ deleted: z.boolean(), path: z.string() }) } },
        },
        400: {
          description: '非法路径',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      const { path: relPath } = c.req.valid('query');
      try {
        const deleted = await deps.capabilities.deleteSkillFile(name, relPath);
        return c.json({ deleted, path: relPath }, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Failed to delete file', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/skills/{name}`,
      tags: ['Skills'],
      summary: '获取指定 Skill 的完整 SKILL.md 内容',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
      },
      responses: {
        200: {
          description: 'Skill 详情',
          content: { 'application/json': { schema: SkillDetailSchema } },
        },
        400: {
          description: '非法 Skill 名称',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
        404: {
          description: 'Skill 不存在',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      try {
        const skill = await deps.capabilities.getSkill(name);
        if (!skill) return c.json({ error: 'Skill not found', code: 'SKILL_NOT_FOUND' }, 404);
        return c.json(skill, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid skill name', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: `${API_PREFIX}/v1/skills/{name}`,
      tags: ['Skills'],
      summary: '在线创建或更新 Skill（热生效，无需重启 Pod 或重新出包）',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
        body: {
          required: true,
          content: { 'application/json': { schema: UpsertSkillRequestSchema } },
        },
      },
      responses: {
        200: {
          description: '保存成功',
          content: { 'application/json': { schema: SkillDetailSchema } },
        },
        400: {
          description: '非法 Skill 名称',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      const body = c.req.valid('json');
      try {
        const skill = await deps.capabilities.upsertSkill(name, body.content);
        return c.json(skill, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid skill name', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'delete',
      path: `${API_PREFIX}/v1/skills/{name}`,
      tags: ['Skills'],
      summary: '删除指定 Skill',
      request: {
        params: z.object({ name: z.string().openapi({ param: { name: 'name', in: 'path' } }) }),
      },
      responses: {
        200: {
          description: '删除结果',
          content: { 'application/json': { schema: z.object({ deleted: z.boolean(), name: z.string() }) } },
        },
        400: {
          description: '非法 Skill 名称',
          content: { 'application/json': { schema: ErrorResponseSchema } },
        },
      },
    }),
    async (c) => {
      const { name } = c.req.valid('param');
      try {
        const deleted = await deps.capabilities.deleteSkill(name);
        return c.json({ deleted, name }, 200);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid skill name', code: 'BAD_REQUEST' }, 400);
      }
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: `${API_PREFIX}/v1/config/system-prompt`,
      tags: ['Management'],
      summary: '获取当前生效的默认系统提示词',
      responses: {
        200: {
          description: '默认系统提示词',
          content: { 'application/json': { schema: SystemPromptSchema } },
        },
      },
    }),
    async (c) => {
      const prompt = await deps.capabilities.getSystemPrompt();
      return c.json(prompt, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'put',
      path: `${API_PREFIX}/v1/config/system-prompt`,
      tags: ['Management'],
      summary: '在线更新默认系统提示词（持久化至 PVC，热生效）',
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: z.object({ content: z.string() }) } },
        },
      },
      responses: {
        200: {
          description: '更新成功',
          content: { 'application/json': { schema: SystemPromptSchema } },
        },
      },
    }),
    async (c) => {
      const { content } = c.req.valid('json');
      await deps.capabilities.setSystemPrompt(content);
      return c.json({ content, source: 'pvc-override' as const }, 200);
    },
  );

  // --- OpenAPI 3.1 Document (根路径与前缀路径均暴露) ---

  const openApiDocConfig = {
    openapi: '3.1.0',
    info: {
      title: 'agent-runtime-server',
      version: '1.1.0',
      description:
        '企业级内网离线 Claude Code Agent Runtime (agent-runtime-server)：支持全自动无审批 SSE、前端多轮交互审批/澄清 SSE、标准 AG-UI 协议、Bifrost 双协议模型+MCP 网关、Skills/Prompt 在线热管理与 PostgreSQL + OTel 全链路可观测。',
    },
    servers: [
      {
        url: '/',
        description: 'Current Runtime Endpoint',
      },
    ],
  };

  app.doc(`${API_PREFIX}/openapi.json`, openApiDocConfig);
  app.doc('/openapi.json', openApiDocConfig);

  return app;
}
