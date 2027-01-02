import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import {
  All,
  BadRequestException,
  Controller,
  ForbiddenException,
  NotFoundException,
  Param,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import {
  IdentityResolutionError,
  IdentityResolver,
  Public,
  type AuthenticatedUser,
} from '@nova-cbb/platform-http';
import type { Request, Response } from 'express';
import {
  loadAgentPlatformConfig,
  type AgentPlatformConfig,
  type McpHubProxyKeyRule,
} from './agent-platform.config';
import { McpHubClient } from './clients/mcp-hub.client';
import { TraceStoreService } from './clients/trace-store.service';

const SAFE_TARGET_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const FORWARD_REQ_HEADERS = [
  'accept',
  'content-type',
  'mcp-session-id',
  'mcp-protocol-version',
  'last-event-id',
] as const;

const FORWARD_RES_HEADERS = [
  'content-type',
  'cache-control',
  'mcp-session-id',
  'mcp-protocol-version',
] as const;

const SENSITIVE_KEY_RE =
  /pass(word)?|secret|token|authorization|api[-_]?key|credential|private[-_]?key/i;

const TOKEN_TEXT_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /\b(?:sk|pk)-(?:proj-|ant-|lf-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[API_KEY_REDACTED]',
  },
  {
    pattern: /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: '$1[TOKEN_REDACTED]',
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[JWT_REDACTED]',
  },
  {
    pattern: /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]*:)([^@\s/]+)(@)/gi,
    replacement: '$1[DB_PASS_REDACTED]$3',
  },
];

function extractBearerOrApiKey(req: Request): string | undefined {
  const apiKeyHeader = req.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
    return apiKeyHeader.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return undefined;
}

function keyFingerprint(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 8);
}

function safeEqualSecret(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function matchKeyRule(
  provided: string,
  rules: McpHubProxyKeyRule[],
): McpHubProxyKeyRule | undefined {
  let matchedRule: McpHubProxyKeyRule | undefined;
  for (const rule of rules) {
    if (safeEqualSecret(provided, rule.key)) {
      matchedRule = rule;
    }
  }
  return matchedRule;
}

function matchApiKey(provided: string, allowedKeys: string[]): boolean {
  let matched = false;
  for (const key of allowedKeys) {
    if (safeEqualSecret(provided, key)) {
      matched = true;
    }
  }
  return matched;
}

function isTargetAllowedByRule(
  rule: McpHubProxyKeyRule,
  target: string,
  targetKind: 'group' | 'server' | 'target',
): boolean {
  if (rule.allowAll === true) return true;
  if (targetKind === 'group') {
    return Boolean(rule.allowedGroups?.includes(target));
  }
  if (targetKind === 'server') {
    return Boolean(rule.allowedServers?.includes(target));
  }
  return Boolean(rule.allowedGroups?.includes(target) || rule.allowedServers?.includes(target));
}

function sanitizeAuditString(input: string, maxStringLen = 2_000): string {
  let out = input;
  for (const { pattern, replacement } of TOKEN_TEXT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  if (out.length > maxStringLen) {
    return `${out.slice(0, maxStringLen)}... [TRUNCATED: ${input.length} chars]`;
  }
  return out;
}

function sanitizeValueRecursive(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 8) return '[MAX_DEPTH]';
  if (typeof value === 'string') return sanitizeAuditString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeValueRecursive(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValueRecursive(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function sanitizeProxyAuditPayload(value: unknown, maxChars = 16_000): unknown {
  if (value === undefined) return undefined;
  const sanitized = sanitizeValueRecursive(value);
  try {
    const serialized = JSON.stringify(sanitized);
    if (serialized && serialized.length > maxChars) {
      return {
        truncated: true,
        originalChars: serialized.length,
        preview: serialized.slice(0, maxChars),
      };
    }
  } catch {
    return { truncated: true, preview: '[UNSERIALIZABLE]' };
  }
  return sanitized;
}

function extractRpcMeta(body: unknown): { method?: string; toolName?: string; rpcId?: unknown } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const obj = body as Record<string, unknown>;
  const method = typeof obj.method === 'string' ? obj.method : undefined;
  const params =
    obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
      ? (obj.params as Record<string, unknown>)
      : undefined;
  const toolName =
    method === 'tools/call' && typeof params?.name === 'string' ? params.name : undefined;
  return { method, toolName, rpcId: obj.id };
}

function extractQuerySuffix(originalUrl: string | undefined): string {
  if (!originalUrl) return '';
  const idx = originalUrl.indexOf('?');
  return idx >= 0 ? originalUrl.slice(idx) : '';
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: string; code?: string };
  return (
    err.name === 'AbortError' ||
    err.code === 'ABORT_ERR' ||
    err.code === 'ERR_STREAM_PREMATURE_CLOSE'
  );
}

/**
 * 经 control-plane 统一代理对外暴露 MCPHub 中已上传/注册的 MCP（支持 Streamable HTTP / SSE）。
 * 挂载路径：
 * - /api/mcp/hub/groups/:group   （按分组隔离接入，推荐）
 * - /api/mcp/hub/servers/:server （按服务名接入）
 * - /api/mcp/hub/:target         （简写，透传至 MCPHub /mcp/:target）
 *
 * ApiResponseInterceptor 已自动放行包含 /mcp/ 的路径，保持原生 JSON-RPC / SSE 协议格式。
 * 鉴权策略：
 * - 优先校验代理 API Key（MCP_HUB_PROXY_KEY_RULES_JSON 支持分组/服务级隔离，MCP_HUB_PROXY_API_KEYS 可配合 MCP_HUB_PROXY_ALLOWED_TARGETS）；
 * - 否则显式调用 IdentityResolver 校验平台网关 Header / OIDC Cookie / SSO Bearer，且仅放行 admin / operator 角色。
 */
@ApiTags('mcp-proxy')
@ApiBearerAuth()
@Public()
@Controller('mcp/hub')
export class McpHubProxyController {
  private readonly logger: LoggerApi;

  constructor(
    private readonly mcpHub: McpHubClient,
    private readonly traceStore: TraceStoreService,
    private readonly identityResolver: IdentityResolver,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(McpHubProxyController.name);
  }

  @All('groups/:group')
  @ApiOperation({ summary: '对外 MCPHub 分组代理（Streamable HTTP / SSE）' })
  proxyGroup(@Param('group') group: string, @Req() req: Request, @Res() res: Response) {
    return this.forward(group, 'group', req, res);
  }

  @All('servers/:server')
  @ApiOperation({ summary: '对外 MCPHub 单服务代理（Streamable HTTP / SSE）' })
  proxyServer(@Param('server') server: string, @Req() req: Request, @Res() res: Response) {
    return this.forward(server, 'server', req, res);
  }

  @All(':target')
  @ApiOperation({ summary: '对外 MCPHub 通用目标代理（Streamable HTTP / SSE）' })
  proxyTarget(@Param('target') target: string, @Req() req: Request, @Res() res: Response) {
    return this.forward(target, 'target', req, res);
  }

  private async resolveCaller(
    req: Request,
    target: string,
    targetKind: 'group' | 'server' | 'target',
    config: AgentPlatformConfig,
  ): Promise<{ userId: string; tenantId: string; authSource: string }> {
    const providedKey = extractBearerOrApiKey(req);

    // 路径 A：API Key（优先匹配细粒度作用域规则，再匹配兼容的扁平 Key 列表）
    if (providedKey) {
      if (config.mcpHubProxyKeyRules.length > 0) {
        const rule = matchKeyRule(providedKey, config.mcpHubProxyKeyRules);
        if (rule) {
          if (!isTargetAllowedByRule(rule, target, targetKind)) {
            throw new ForbiddenException(
              `API key is not authorized to access MCP ${targetKind} "${target}"`,
            );
          }
          return {
            userId: `api-key:${keyFingerprint(providedKey)}`,
            tenantId: 'external',
            authSource: 'api-key-scoped',
          };
        }
      }

      if (
        config.mcpHubProxyApiKeys.length > 0 &&
        matchApiKey(providedKey, config.mcpHubProxyApiKeys)
      ) {
        if (
          config.mcpHubProxyAllowedTargets.length > 0 &&
          !config.mcpHubProxyAllowedTargets.includes(target)
        ) {
          throw new ForbiddenException(
            `API key is not authorized to access MCP ${targetKind} "${target}"`,
          );
        }
        return {
          userId: `api-key:${keyFingerprint(providedKey)}`,
          tenantId: 'external',
          authSource: 'api-key',
        };
      }
    }

    // 路径 B：平台网关 Header / OIDC Cookie / SSO Bearer 显式认证
    let user: AuthenticatedUser | undefined = (req as Request & { user?: AuthenticatedUser }).user;
    if (!user?.id) {
      try {
        user = await this.identityResolver.resolve(
          req.headers,
          (req as Request & { id?: string }).id,
          req.rawHeaders,
        );
      } catch (error) {
        if (error instanceof IdentityResolutionError) {
          const hasKeys =
            config.mcpHubProxyApiKeys.length > 0 || config.mcpHubProxyKeyRules.length > 0;
          throw new UnauthorizedException(
            hasKeys
              ? 'Missing or invalid MCP proxy API key or platform credentials'
              : 'MCP proxy access denied: configure MCP_HUB_PROXY_KEY_RULES_JSON / MCP_HUB_PROXY_API_KEYS or authenticate via platform gateway',
            { cause: error },
          );
        }
        throw error;
      }
    }

    const roles = new Set((user.roles ?? []).map((r) => r.toLowerCase()));
    if (!roles.has('admin') && !roles.has('operator')) {
      throw new ForbiddenException('MCP proxy requires admin or operator role or a scoped API key');
    }

    return {
      userId: user.id,
      tenantId: user.tenantId ?? 'default',
      authSource: user.source ?? 'auth',
    };
  }

  private async forward(
    target: string,
    targetKind: 'group' | 'server' | 'target',
    req: Request,
    res: Response,
  ): Promise<void> {
    const config = loadAgentPlatformConfig();
    if (!config.mcpHubProxyEnabled) {
      throw new NotFoundException('MCPHub external proxy is disabled');
    }

    const trimmedTarget = target.trim();
    if (!SAFE_TARGET_RE.test(trimmedTarget)) {
      throw new BadRequestException('Invalid MCP target name');
    }

    const caller = await this.resolveCaller(req, trimmedTarget, targetKind, config);
    const startTime = new Date();
    const rpcMeta = extractRpcMeta(req.body);
    const traceId = `mcp-${randomUUID()}`;
    const traceName = rpcMeta.toolName
      ? `mcp-proxy:${trimmedTarget}/${rpcMeta.toolName}`
      : `mcp-proxy:${trimmedTarget}${rpcMeta.method ? `:${rpcMeta.method}` : ''}`;

    const querySuffix = extractQuerySuffix(req.originalUrl ?? req.url);
    const upstreamUrl = `${config.mcpHubUrl}/mcp/${encodeURIComponent(trimmedTarget)}${querySuffix}`;
    const method = req.method.toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'DELETE';
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), config.mcpHubProxyTimeoutMs);
    let clientDisconnected = false;
    let activeNodeStream: Readable | null = null;

    const onClientClose = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        abortController.abort();
        activeNodeStream?.destroy();
      }
    };
    res.on('close', onClientClose);

    const sanitizedInput = hasBody ? sanitizeProxyAuditPayload(req.body) : undefined;

    try {
      const baseHeaders: Record<string, string> = {};
      for (const name of FORWARD_REQ_HEADERS) {
        const val = req.headers[name];
        if (typeof val === 'string' && val.trim()) {
          baseHeaders[name] = val;
        }
      }
      if (!baseHeaders.accept) {
        baseHeaders.accept = 'application/json, text/event-stream';
      }

      const upstreamBody =
        hasBody && req.body !== undefined
          ? typeof req.body === 'string' || Buffer.isBuffer(req.body)
            ? req.body
            : JSON.stringify(req.body)
          : undefined;

      if (upstreamBody !== undefined && !baseHeaders['content-type']) {
        baseHeaders['content-type'] = 'application/json';
      }

      const doFetch = async (forceRefreshAuth: boolean) => {
        const authHeaders = await this.mcpHub.getAuthHeaders(forceRefreshAuth);
        return fetch(upstreamUrl, {
          method,
          headers: { ...baseHeaders, ...authHeaders },
          body: upstreamBody,
          signal: abortController.signal,
        });
      };

      let upstreamRes = await doFetch(false);
      // 上游 MCPHub 重启导致缓存管理员 Token 失效时自动刷新并重试一次
      if (upstreamRes.status === 401 && !clientDisconnected) {
        await upstreamRes.body?.cancel().catch(() => undefined);
        upstreamRes = await doFetch(true);
      }

      const contentType = upstreamRes.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream')) {
        // 仅限制建连/首包超时，建立 SSE 长连接后清除定时器避免误杀
        clearTimeout(timer);
      }

      res.status(upstreamRes.status);
      for (const name of FORWARD_RES_HEADERS) {
        const val = upstreamRes.headers.get(name);
        if (val) res.setHeader(name, val);
      }
      if (contentType.includes('text/event-stream')) {
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
      }

      if (upstreamRes.body) {
        const nodeStream = Readable.fromWeb(
          upstreamRes.body as unknown as NodeWebReadableStream,
        );
        activeNodeStream = nodeStream;
        await pipeline(nodeStream, res);
      } else {
        res.end();
      }

      const endTime = new Date();
      void this.traceStore.recordProxyTrace({
        traceId,
        name: traceName,
        userId: caller.userId,
        tenantId: caller.tenantId,
        target: trimmedTarget,
        status: upstreamRes.ok ? 'completed' : 'failed',
        statusMessage: upstreamRes.ok ? undefined : `Upstream HTTP ${upstreamRes.status}`,
        tags: ['mcp-proxy', targetKind, ...(rpcMeta.method ? [rpcMeta.method] : [])],
        input: sanitizedInput,
        metadata: {
          httpMethod: method,
          httpStatus: upstreamRes.status,
          targetKind,
          authSource: caller.authSource,
          rpcMethod: rpcMeta.method ?? null,
          toolName: rpcMeta.toolName ?? null,
        },
        startTime,
        endTime,
        latencyMs: endTime.getTime() - startTime.getTime(),
      });
    } catch (error) {
      const endTime = new Date();
      const message = error instanceof Error ? error.message : String(error);
      const isClientAbort = clientDisconnected && isAbortLikeError(error);

      if (!isClientAbort) {
        this.logger.error(error, `MCPHub proxy request failed for target=${trimmedTarget}`);
      }

      void this.traceStore.recordProxyTrace({
        traceId,
        name: traceName,
        userId: caller.userId,
        tenantId: caller.tenantId,
        target: trimmedTarget,
        status: isClientAbort ? 'completed' : 'failed',
        statusMessage: isClientAbort ? 'Client disconnected' : message.slice(0, 500),
        tags: ['mcp-proxy', targetKind, ...(rpcMeta.method ? [rpcMeta.method] : [])],
        input: sanitizedInput,
        metadata: {
          httpMethod: method,
          targetKind,
          authSource: caller.authSource,
          rpcMethod: rpcMeta.method ?? null,
          toolName: rpcMeta.toolName ?? null,
          clientDisconnected: isClientAbort || undefined,
        },
        startTime,
        endTime,
        latencyMs: endTime.getTime() - startTime.getTime(),
      });

      if (!isClientAbort && !res.headersSent) {
        res.status(502).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: `Upstream MCPHub proxy error: ${message}` },
          id: rpcMeta.rpcId ?? null,
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      clearTimeout(timer);
      res.off('close', onClientClose);
    }
  }
}
