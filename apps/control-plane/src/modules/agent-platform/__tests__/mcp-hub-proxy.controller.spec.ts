import { EventEmitter } from 'node:events';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { AppLogger } from '@nova-cbb/logger';
import { IdentityResolutionError, type IdentityResolver } from '@nova-cbb/platform-http';
import type { Request, Response } from 'express';
import type { McpHubClient } from '../clients/mcp-hub.client';
import type { TraceStoreService } from '../clients/trace-store.service';
import { McpHubProxyController, sanitizeProxyAuditPayload } from '../mcp-hub-proxy.controller';

class MockResponse extends EventEmitter {
  statusCode = 200;
  headers: Record<string, string> = {};
  headersSent = false;
  writableEnded = false;
  chunks: Buffer[] = [];
  jsonBody: unknown;

  status(code: number) {
    this.statusCode = code;
    return this;
  }

  setHeader(key: string, value: string) {
    this.headers[key.toLowerCase()] = value;
  }

  flushHeaders() {
    this.headersSent = true;
  }

  json(body: unknown) {
    this.headersSent = true;
    this.writableEnded = true;
    this.jsonBody = body;
    return this;
  }

  write(chunk: Buffer | string) {
    this.headersSent = true;
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  }

  end(chunk?: Buffer | string) {
    if (chunk) this.write(chunk);
    this.headersSent = true;
    this.writableEnded = true;
    this.emit('finish');
    return this;
  }

  getBodyText() {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

function makeRequest(overrides?: Partial<Request>): Request {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    originalUrl: '/api/mcp/hub/groups/ops?sessionId=s1',
    url: '/api/mcp/hub/groups/ops?sessionId=s1',
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_pods' } },
    ...overrides,
  } as unknown as Request;
}

function makeJsonResponse(body: unknown, status = 200): globalThis.Response {
  return new globalThis.Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('McpHubProxyController', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  const mcpHub = {
    getAuthHeaders: jest.fn(),
  } as unknown as McpHubClient;
  const traceStore = {
    recordProxyTrace: jest.fn().mockResolvedValue(undefined),
  } as unknown as TraceStoreService;
  const identityResolver = {
    resolve: jest.fn(),
  } as unknown as IdentityResolver;
  const logger = {
    forContext: jest.fn().mockReturnValue({
      error: jest.fn(),
      warn: jest.fn(),
      info: jest.fn(),
    }),
  } as unknown as AppLogger;

  let controller: McpHubProxyController;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      MCP_HUB_URL: 'http://mcp-hub.test/mcp-hub',
      MCP_HUB_PROXY_ENABLED: 'true',
      MCP_HUB_PROXY_API_KEYS: '',
      MCP_HUB_PROXY_KEY_RULES_JSON: '[]',
      MCP_HUB_PROXY_ALLOWED_TARGETS: '',
    };
    jest.mocked(mcpHub.getAuthHeaders).mockResolvedValue({ Authorization: 'Bearer admin-tok' });
    controller = new McpHubProxyController(mcpHub, traceStore, identityResolver, logger);
  });

  afterAll(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('allows scoped API key for authorized group and forwards query string', async () => {
    process.env.MCP_HUB_PROXY_KEY_RULES_JSON = JSON.stringify([
      { key: 'scoped-key-1', allowedGroups: ['ops'], allowedServers: [] },
    ]);
    const fetchMock = jest.fn().mockResolvedValue(makeJsonResponse({ jsonrpc: '2.0', result: 'ok' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = makeRequest({
      headers: { 'x-api-key': 'scoped-key-1', 'content-type': 'application/json' },
    });
    const res = new MockResponse();

    await controller.proxyGroup('ops', req, res as unknown as Response);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://mcp-hub.test/mcp-hub/mcp/ops?sessionId=s1',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.getBodyText())).toEqual({ jsonrpc: '2.0', result: 'ok' });
    expect(identityResolver.resolve).not.toHaveBeenCalled();
  });

  it('rejects scoped API key accessing unauthorized group or server', async () => {
    process.env.MCP_HUB_PROXY_KEY_RULES_JSON = JSON.stringify([
      { key: 'scoped-key-1', allowedGroups: ['ops'] },
    ]);
    const req = makeRequest({
      headers: { 'x-api-key': 'scoped-key-1' },
    });
    const res = new MockResponse();

    await expect(controller.proxyGroup('finance', req, res as unknown as Response)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(controller.proxyServer('secret-db', req, res as unknown as Response)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('falls back to IdentityResolver and requires admin or operator role', async () => {
    jest.mocked(identityResolver.resolve).mockResolvedValueOnce({
      id: 'normal-user',
      roles: ['user'],
      actorType: 'user',
      source: 'oidc-session',
    });
    await expect(
      controller.proxyGroup('ops', makeRequest({ headers: {} }), new MockResponse() as unknown as Response),
    ).rejects.toThrow(ForbiddenException);

    jest.mocked(identityResolver.resolve).mockRejectedValueOnce(
      new IdentityResolutionError('missing-identity'),
    );
    await expect(
      controller.proxyGroup('ops', makeRequest({ headers: {} }), new MockResponse() as unknown as Response),
    ).rejects.toThrow(UnauthorizedException);

    jest.mocked(identityResolver.resolve).mockResolvedValueOnce({
      id: 'ops-admin',
      roles: ['operator'],
      actorType: 'user',
      source: 'gateway',
    });
    global.fetch = jest
      .fn()
      .mockResolvedValue(makeJsonResponse({ ok: true })) as unknown as typeof fetch;
    const res = new MockResponse();
    await controller.proxyGroup('ops', makeRequest({ headers: {} }), res as unknown as Response);
    expect(res.statusCode).toBe(200);
  });

  it('refreshes MCPHub auth headers once on upstream 401', async () => {
    process.env.MCP_HUB_PROXY_API_KEYS = 'flat-key';
    jest
      .mocked(mcpHub.getAuthHeaders)
      .mockResolvedValueOnce({ Authorization: 'Bearer stale' })
      .mockResolvedValueOnce({ Authorization: 'Bearer fresh' });

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(makeJsonResponse({ error: 'expired' }, 401))
      .mockResolvedValueOnce(makeJsonResponse({ ok: true }, 200));
    global.fetch = fetchMock as unknown as typeof fetch;

    const req = makeRequest({ headers: { authorization: 'Bearer flat-key' } });
    const res = new MockResponse();
    await controller.proxyGroup('ops', req, res as unknown as Response);

    expect(mcpHub.getAuthHeaders).toHaveBeenCalledWith(false);
    expect(mcpHub.getAuthHeaders).toHaveBeenCalledWith(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.statusCode).toBe(200);
  });

  it('redacts secrets and truncates oversized audit payloads', () => {
    const sanitized = sanitizeProxyAuditPayload({
      password: 'plain-password',
      nested: { apiKey: 'my-secret', note: 'Bearer abc.def.ghi' },
      big: 'x'.repeat(20_000),
    }) as { password: string; nested: { apiKey: string; note: string }; big: string };

    expect(sanitized.password).toBe('[REDACTED]');
    expect(sanitized.nested.apiKey).toBe('[REDACTED]');
    expect(sanitized.nested.note).toBe('Bearer [TOKEN_REDACTED]');
    expect(sanitized.big).toContain('[TRUNCATED: 20000 chars]');

    const manyFields: Record<string, string> = {};
    for (let i = 0; i < 12; i += 1) {
      manyFields[`field${i}`] = 'y'.repeat(1_900);
    }
    const truncatedObj = sanitizeProxyAuditPayload(manyFields) as {
      truncated?: boolean;
      originalChars?: number;
      preview?: string;
    };
    expect(truncatedObj.truncated).toBe(true);
    expect((truncatedObj.originalChars ?? 0) > 16_000).toBe(true);
    expect(truncatedObj.preview?.length).toBe(16_000);
  });
});
