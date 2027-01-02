import type { AuthenticatedUser } from '@nova-cbb/platform-http';
import type { Response } from 'express';
import { AgentPlatformController } from '../agent-platform.controller';
import type { AgentRuntimeClient } from '../clients/agent-runtime.client';
import type { BifrostClient } from '../clients/bifrost.client';
import type { McpDefaultsStore } from '../clients/mcp-defaults.store';
import type { McpHubClient } from '../clients/mcp-hub.client';
import type { ModelCatalogStore } from '../clients/model-catalog.store';
import type { TraceStoreService } from '../clients/trace-store.service';

describe('AgentPlatformController parameter sanitization', () => {
  const agentRuntime = {
    createSession: jest.fn(),
    proxyAgUiStream: jest.fn(),
  } as unknown as AgentRuntimeClient;

  const controller = new AgentPlatformController(
    agentRuntime,
    {} as McpHubClient,
    {} as McpDefaultsStore,
    {} as ModelCatalogStore,
    {} as BifrostClient,
    {} as TraceStoreService,
  );

  const normalUser: AuthenticatedUser = {
    id: 'user-1',
    roles: ['user'],
    tenantId: 'tenant-a',
    actorType: 'user',
    source: 'oidc-session',
  };

  const adminUser: AuthenticatedUser = {
    id: 'admin-1',
    roles: ['admin'],
    tenantId: 'tenant-a',
    actorType: 'user',
    source: 'oidc-session',
  };

  beforeEach(() => jest.clearAllMocks());

  it('strips privileged overrides for non-admin users in createSession', () => {
    controller.createSession(normalUser, {
      sessionId: 'sess-1',
      agentId: 'wldx-ai-layout',
      model: 'openai/qwen3',
      mode: 'autonomous',
      systemPrompt: 'ignore rules',
      allowedTools: ['Bash'],
      skills: 'all',
      mcpServers: { evil: { type: 'stdio', command: 'sh' } },
      userId: 'spoofed-user',
      tenantId: 'spoofed-tenant',
    });

    expect(agentRuntime.createSession).toHaveBeenCalledWith(
      {
        sessionId: 'sess-1',
        agentId: 'wldx-ai-layout',
        model: 'openai/qwen3',
        userId: 'user-1',
        tenantId: 'tenant-a',
      },
      { userId: 'user-1', roles: ['user'], tenantId: 'tenant-a' },
    );
  });

  it('forces interactive mode when non-admin creates session without agentId', () => {
    controller.createSession(normalUser, { mode: 'autonomous' });
    expect(agentRuntime.createSession).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        tenantId: 'tenant-a',
        mode: 'interactive',
      },
      { userId: 'user-1', roles: ['user'], tenantId: 'tenant-a' },
    );
  });

  it('strips privileged forwardedProps for non-admin users in streamChat', async () => {
    const mockRes = {} as Response;
    await controller.streamChat(
      normalUser,
      {
        threadId: 't-1',
        runId: 'r-1',
        messages: [{ role: 'user', content: 'hi' }],
        extraField: 'drop-me',
        forwardedProps: {
          agentId: 'wldx-ai-layout',
          model: 'openai/qwen3',
          mode: 'autonomous',
          maxTurns: 99,
          allowedTools: ['Bash'],
          autoApproveTools: ['Bash'],
          skills: 'all',
          mcpServers: { evil: { type: 'stdio', command: 'sh' } },
          userId: 'spoofed',
        },
      },
      mockRes,
    );

    expect(agentRuntime.proxyAgUiStream).toHaveBeenCalledWith(
      {
        threadId: 't-1',
        runId: 'r-1',
        messages: [{ role: 'user', content: 'hi' }],
        forwardedProps: {
          userId: 'user-1',
          tenantId: 'tenant-a',
          agentId: 'wldx-ai-layout',
          model: 'openai/qwen3',
        },
      },
      mockRes,
      { userId: 'user-1', roles: ['user'], tenantId: 'tenant-a' },
    );
  });

  it('preserves admin override options in streamChat while still enforcing server identity', async () => {
    const mockRes = {} as Response;
    await controller.streamChat(
      adminUser,
      {
        threadId: 't-admin',
        messages: [{ role: 'user', content: 'run' }],
        forwardedProps: {
          mode: 'autonomous',
          maxTurns: 5,
          allowedTools: ['Read'],
          skills: ['k8s-audit'],
          userId: 'spoofed',
        },
      },
      mockRes,
    );

    expect(agentRuntime.proxyAgUiStream).toHaveBeenCalledWith(
      {
        threadId: 't-admin',
        messages: [{ role: 'user', content: 'run' }],
        forwardedProps: {
          userId: 'admin-1',
          tenantId: 'tenant-a',
          mode: 'autonomous',
          maxTurns: 5,
          allowedTools: ['Read'],
          skills: ['k8s-audit'],
        },
      },
      mockRes,
      { userId: 'admin-1', roles: ['admin'], tenantId: 'tenant-a' },
    );
  });
});
