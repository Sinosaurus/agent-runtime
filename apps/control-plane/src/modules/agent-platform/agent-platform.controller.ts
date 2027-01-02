import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles, type AuthenticatedUser } from '@nova-cbb/platform-http';
import type { Request, Response } from 'express';
import { AgentRuntimeClient, type RuntimeActorContext } from './clients/agent-runtime.client';
import { BifrostClient } from './clients/bifrost.client';
import { McpDefaultsStore, type McpDefaultsConfig } from './clients/mcp-defaults.store';
import { McpHubClient } from './clients/mcp-hub.client';
import { ModelCatalogStore, type ModelCatalogConfig } from './clients/model-catalog.store';
import { TraceStoreService } from './clients/trace-store.service';

const isAdminUser = (user: AuthenticatedUser): boolean =>
  user.roles.some((r) => r.toLowerCase() === 'admin');

const toActorContext = (user: AuthenticatedUser): RuntimeActorContext => ({
  userId: user.id,
  roles: user.roles,
  tenantId: user.tenantId ?? 'default',
});

function sanitizeSessionCreatePayload(
  body: Record<string, unknown>,
  user: AuthenticatedUser,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    userId: user.id,
    tenantId: user.tenantId ?? 'default',
  };
  if (typeof body.sessionId === 'string' && body.sessionId.trim()) {
    payload.sessionId = body.sessionId.trim();
  }
  if (typeof body.agentId === 'string' && body.agentId.trim()) {
    payload.agentId = body.agentId.trim();
  }
  if (typeof body.model === 'string' && body.model.trim()) {
    payload.model = body.model.trim();
  }

  if (isAdminUser(user)) {
    if (body.mode === 'autonomous' || body.mode === 'interactive') payload.mode = body.mode;
    if (typeof body.systemPrompt === 'string') payload.systemPrompt = body.systemPrompt;
    if (Array.isArray(body.allowedTools)) payload.allowedTools = body.allowedTools;
    if (body.skills === 'all' || Array.isArray(body.skills)) payload.skills = body.skills;
    if (body.mcpServers && typeof body.mcpServers === 'object' && !Array.isArray(body.mcpServers)) {
      payload.mcpServers = body.mcpServers;
    }
  } else if (!payload.agentId) {
    // 非管理员未绑定智能体时强制走交互审批模式，防止绕过 HITL
    payload.mode = 'interactive';
  }

  return payload;
}

function sanitizeChatStreamPayload(
  body: Record<string, unknown>,
  user: AuthenticatedUser,
): Record<string, unknown> {
  const existingProps =
    body.forwardedProps &&
    typeof body.forwardedProps === 'object' &&
    !Array.isArray(body.forwardedProps)
      ? (body.forwardedProps as Record<string, unknown>)
      : {};

  const safeProps: Record<string, unknown> = {
    userId: user.id,
    tenantId: user.tenantId ?? 'default',
  };
  if (typeof existingProps.agentId === 'string' && existingProps.agentId.trim()) {
    safeProps.agentId = existingProps.agentId.trim();
  }
  if (typeof existingProps.model === 'string' && existingProps.model.trim()) {
    safeProps.model = existingProps.model.trim();
  }

  if (isAdminUser(user)) {
    if (existingProps.mode === 'autonomous' || existingProps.mode === 'interactive') {
      safeProps.mode = existingProps.mode;
    }
    if (typeof existingProps.maxTurns === 'number' && Number.isFinite(existingProps.maxTurns)) {
      safeProps.maxTurns = existingProps.maxTurns;
    }
    if (Array.isArray(existingProps.allowedTools)) {
      safeProps.allowedTools = existingProps.allowedTools;
    }
    if (Array.isArray(existingProps.autoApproveTools)) {
      safeProps.autoApproveTools = existingProps.autoApproveTools;
    }
    if (existingProps.skills === 'all' || Array.isArray(existingProps.skills)) {
      safeProps.skills = existingProps.skills;
    }
    if (
      existingProps.mcpServers &&
      typeof existingProps.mcpServers === 'object' &&
      !Array.isArray(existingProps.mcpServers)
    ) {
      safeProps.mcpServers = existingProps.mcpServers;
    }
  }

  const payload: Record<string, unknown> = {
    threadId: body.threadId,
    messages: body.messages,
    forwardedProps: safeProps,
  };
  if (typeof body.runId === 'string' && body.runId.trim()) {
    payload.runId = body.runId.trim();
  }
  return payload;
}

const parsePositiveInt = (
  raw: string | undefined,
  fallback?: number,
  max?: number,
): number | undefined => {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  const truncated = Math.trunc(parsed);
  return max !== undefined ? Math.min(truncated, max) : truncated;
};

@ApiTags('Agent Platform Control Plane')
@Controller('platform')
export class AgentPlatformController {
  constructor(
    private readonly agentRuntime: AgentRuntimeClient,
    private readonly mcpHub: McpHubClient,
    private readonly mcpDefaults: McpDefaultsStore,
    private readonly modelCatalog: ModelCatalogStore,
    private readonly bifrost: BifrostClient,
    private readonly traceStore: TraceStoreService,
  ) {}

  @Get('overview')
  @ApiOperation({ summary: '获取底层 4 大基础设施（Agent Runtime / MCPHub / Bifrost / PG Trace）在线状态' })
  async getOverview() {
    const [agentRuntime, mcpHub, bifrost, traceStore] = await Promise.all([
      this.agentRuntime.checkHealth(),
      this.mcpHub.checkHealth(),
      this.bifrost.checkHealth(),
      this.traceStore.checkHealth(),
    ]);
    return {
      services: { agentRuntime, mcpHub, bifrost, traceStore },
      checkedAt: new Date().toISOString(),
    };
  }

  // ==================== Agents ====================

  @Get('agents')
  @ApiOperation({ summary: '列出可用智能体' })
  listAgents() {
    return this.agentRuntime.listAgents();
  }

  @Get('agents/:agentId')
  @ApiOperation({ summary: '获取智能体详情（含 AGENT.md、Skill 白名单与 MCP Group）' })
  getAgent(@Param('agentId') agentId: string) {
    return this.agentRuntime.getAgent(agentId);
  }

  @Roles('admin')
  @Put('agents/:agentId')
  @ApiOperation({ summary: '创建或更新隔离智能体配置（仅管理员）' })
  upsertAgent(@Param('agentId') agentId: string, @Body() body: Record<string, unknown>) {
    return this.agentRuntime.upsertAgent(agentId, body);
  }

  @Roles('admin')
  @Delete('agents/:agentId')
  @ApiOperation({ summary: '删除智能体配置（仅管理员）' })
  deleteAgent(@Param('agentId') agentId: string) {
    return this.agentRuntime.deleteAgent(agentId);
  }

  // ==================== Skills ====================

  @Get('skills')
  @ApiOperation({ summary: '列出所有已安装 Skill' })
  listSkills() {
    return this.agentRuntime.listSkills();
  }

  @Roles('admin')
  @Post('skills/import')
  @ApiOperation({ summary: '导入 Skill 离线包（.zip 目录包或单文件 .md，仅管理员）' })
  importSkillPackage(@Req() req: Request) {
    return this.agentRuntime.importSkillPackage(req);
  }

  @Roles('admin')
  @Get('skills/:name/export')
  @ApiOperation({ summary: '导出指定 Skill 目录为 .zip 归档包（仅管理员）' })
  exportSkillZip(@Param('name') name: string, @Res() res: Response) {
    return this.agentRuntime.exportSkillZip(name, res);
  }

  @Roles('admin')
  @Get('skills/:name/file')
  @ApiOperation({ summary: '读取 Skill 包内的单个文件（仅管理员）' })
  getSkillFile(@Param('name') name: string, @Query('path') filePath: string) {
    if (!filePath || !filePath.trim()) {
      throw new BadRequestException('Query parameter "path" is required.');
    }
    return this.agentRuntime.getSkillFile(name, filePath.trim());
  }

  @Roles('admin')
  @Put('skills/:name/file')
  @ApiOperation({ summary: '在线创建或更新 Skill 包内单个文本文件（仅管理员）' })
  upsertSkillFile(
    @Param('name') name: string,
    @Body() body: { path?: unknown; content?: unknown },
  ) {
    if (typeof body?.path !== 'string' || !body.path.trim()) {
      throw new BadRequestException('path must be a non-empty string.');
    }
    if (typeof body?.content !== 'string') {
      throw new BadRequestException('content must be a string.');
    }
    return this.agentRuntime.upsertSkillFile(name, body.path.trim(), body.content);
  }

  @Roles('admin')
  @Delete('skills/:name/file')
  @ApiOperation({ summary: '删除 Skill 包内单个辅助文件（仅管理员）' })
  deleteSkillFile(@Param('name') name: string, @Query('path') filePath: string) {
    if (!filePath || !filePath.trim()) {
      throw new BadRequestException('Query parameter "path" is required.');
    }
    return this.agentRuntime.deleteSkillFile(name, filePath.trim());
  }

  @Roles('admin')
  @Get('skills/:name')
  @ApiOperation({ summary: '获取指定 SKILL.md 内容（仅管理员）' })
  getSkill(@Param('name') name: string) {
    return this.agentRuntime.getSkill(name);
  }

  @Roles('admin')
  @Put('skills/:name')
  @ApiOperation({ summary: '创建或热更新 SKILL.md（仅管理员）' })
  upsertSkill(@Param('name') name: string, @Body() body: { content?: unknown }) {
    if (typeof body?.content !== 'string' || !body.content.trim()) {
      throw new BadRequestException('Skill content must be a non-empty string.');
    }
    return this.agentRuntime.upsertSkill(name, body.content);
  }

  @Roles('admin')
  @Delete('skills/:name')
  @ApiOperation({ summary: '删除指定 Skill（仅管理员）' })
  deleteSkill(@Param('name') name: string) {
    return this.agentRuntime.deleteSkill(name);
  }

  // ==================== Sessions & AG-UI SSE Chat ====================

  @Post('sessions')
  @ApiOperation({ summary: '创建与指定智能体绑定的隔离会话' })
  createSession(@CurrentUser() user: AuthenticatedUser, @Body() body: Record<string, unknown>) {
    const actor = toActorContext(user);
    return this.agentRuntime.createSession(sanitizeSessionCreatePayload(body, user), actor);
  }

  @Delete('sessions/:sessionId')
  @ApiOperation({ summary: '删除会话（校验会话归属，仅本人或管理员可删）' })
  deleteSession(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.agentRuntime.deleteSession(sessionId, toActorContext(user));
  }

  @Post('sessions/:sessionId/interactions/:interactionId')
  @ApiOperation({ summary: '提交高危工具 HITL 审批或澄清回答（校验会话归属）' })
  submitInteraction(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Param('interactionId') interactionId: string,
    @Body() body: Record<string, unknown>,
  ) {
    if (body?.decision !== 'allow' && body?.decision !== 'deny') {
      throw new BadRequestException('decision must be "allow" or "deny".');
    }
    return this.agentRuntime.submitInteraction(sessionId, interactionId, body, toActorContext(user));
  }

  @Post('chat/stream')
  @ApiOperation({ summary: 'AG-UI SSE 流式对话透传（自动注入当前 SSO 用户身份）' })
  async streamChat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const payload = sanitizeChatStreamPayload(body, user);
    await this.agentRuntime.proxyAgUiStream(payload, res, toActorContext(user));
  }

  // ==================== MCPHub Headless Management ====================

  @Roles('admin')
  @Get('mcp/servers')
  @ApiOperation({ summary: '列出 MCPHub 中的全部 MCP Server（仅管理员）' })
  listMcpServers() {
    return this.mcpHub.listServers();
  }

  @Roles('admin')
  @Get('mcp/servers/:name')
  @ApiOperation({ summary: '获取单个 MCP Server 完整详情（含工具列表、参数 Schema、连接状态与配置，仅管理员）' })
  getMcpServerDetail(@Param('name') name: string) {
    return this.mcpHub.getServerDetail(name);
  }

  @Roles('admin')
  @Post('mcp/servers/:name/reload')
  @ApiOperation({ summary: '重连并刷新指定 MCP Server 的工具与状态（仅管理员）' })
  reloadMcpServer(@Param('name') name: string) {
    return this.mcpHub.reloadServer(name);
  }

  @Roles('admin')
  @Post('mcp/servers/:name/tools/call')
  @ApiOperation({ summary: '在线调试调用指定 MCP Server 的单个工具（Playground，仅管理员）' })
  callMcpServerTool(
    @Param('name') name: string,
    @Body() body: { toolName?: string; tool?: string; arguments?: Record<string, unknown> },
  ) {
    return this.mcpHub.callTool(name, body.toolName ?? body.tool ?? '', body.arguments ?? {});
  }

  @Roles('admin')
  @Post('mcp/servers')
  @ApiOperation({ summary: '新增 MCP Server（仅管理员）' })
  createMcpServer(@Body() body: Record<string, unknown>) {
    return this.mcpHub.createServer(body);
  }

  @Roles('admin')
  @Put('mcp/servers/:name')
  @ApiOperation({ summary: '更新 MCP Server（仅管理员）' })
  updateMcpServer(@Param('name') name: string, @Body() body: Record<string, unknown>) {
    return this.mcpHub.updateServer(name, body);
  }

  @Roles('admin')
  @Delete('mcp/servers/:name')
  @ApiOperation({ summary: '删除 MCP Server（仅管理员）' })
  deleteMcpServer(@Param('name') name: string) {
    return this.mcpHub.deleteServer(name);
  }

  @Roles('admin')
  @Post('mcp/packages/upload')
  @ApiOperation({ summary: '上传离线 MCP 安装包（.mcpb / .dxt）到 MCPHub 解压并解析 manifest（仅管理员）' })
  uploadMcpPackage(@Req() req: Request) {
    return this.mcpHub.uploadMcpbPackage(req);
  }

  @Roles('admin')
  @Get('mcp/defaults')
  @ApiOperation({ summary: '获取平台级 MCP 默认注入参数（Host / Token 等，仅管理员）' })
  getMcpDefaults() {
    return this.mcpDefaults.get();
  }

  @Roles('admin')
  @Put('mcp/defaults')
  @ApiOperation({ summary: '热更新平台级 MCP 默认注入参数（持久化到 PVC，仅管理员）' })
  updateMcpDefaults(@Body() body: Partial<McpDefaultsConfig>) {
    return this.mcpDefaults.save(body);
  }

  @Roles('admin')
  @Post('mcp/defaults/sync-all')
  @ApiOperation({ summary: '将平台级默认注入参数批量同步到所有已注册 MCP Server（仅管理员）' })
  syncMcpDefaultsToAll(@Body() body?: { overwriteExisting?: boolean }) {
    return this.mcpHub.syncDefaultsToAllServers(Boolean(body?.overwriteExisting));
  }

  @Roles('admin')
  @Get('mcp/groups')
  @ApiOperation({ summary: '列出 MCPHub 隔离分组（仅管理员）' })
  listMcpGroups() {
    return this.mcpHub.listGroups();
  }

  @Roles('admin')
  @Post('mcp/groups')
  @ApiOperation({ summary: '创建 MCPHub 隔离分组（仅管理员）' })
  createMcpGroup(@Body() body: Record<string, unknown>) {
    return this.mcpHub.createGroup(body);
  }

  @Roles('admin')
  @Put('mcp/groups/:id')
  @ApiOperation({ summary: '更新 MCPHub 隔离分组（仅管理员）' })
  updateMcpGroup(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.mcpHub.updateGroup(id, body);
  }

  @Roles('admin')
  @Delete('mcp/groups/:id')
  @ApiOperation({ summary: '删除 MCPHub 隔离分组（仅管理员）' })
  deleteMcpGroup(@Param('id') id: string) {
    return this.mcpHub.deleteGroup(id);
  }

  // ==================== Bifrost LLM Gateway Governance ====================

  @Roles('admin')
  @Get('models/providers')
  @ApiOperation({ summary: '列出 Bifrost 模型供应商（仅管理员）' })
  listProviders() {
    return this.bifrost.listProviders();
  }

  @Get('models')
  @ApiOperation({ summary: '列出可用模型列表（合并 Bifrost Gateway 实时模型与平台配置模型）' })
  listModels() {
    return this.bifrost.listMergedModels();
  }

  @Roles('admin')
  @Get('models/config')
  @ApiOperation({ summary: '获取平台级可用模型与上游供应商配置（.env 种子 + 线上热配置，仅管理员）' })
  getModelsConfig() {
    const config = this.modelCatalog.get();
    const envSeed = this.modelCatalog.getEnvSeed();
    return {
      ...config,
      hasPersistedOverride: this.modelCatalog.hasPersistedOverride(),
      envSeedCount: envSeed.models.length + envSeed.providers.length,
    };
  }

  @Roles('admin')
  @Put('models/config')
  @ApiOperation({ summary: '热更新可用模型与上游供应商配置（持久化到 PVC，可选同步到 Bifrost，仅管理员）' })
  async updateModelsConfig(
    @Body() body: Partial<ModelCatalogConfig> & { syncToBifrost?: boolean },
  ) {
    const saved = this.modelCatalog.save(body);
    if (body?.syncToBifrost) {
      const bifrostSync = await this.bifrost.syncConfiguredProvidersToBifrost(saved.providers);
      return { config: saved, bifrostSync };
    }
    return { config: saved };
  }

  @Roles('admin')
  @Post('models/config/sync-bifrost')
  @ApiOperation({ summary: '将平台配置的上游模型供应商批量同步推送到 Bifrost Gateway（仅管理员）' })
  syncModelsConfigToBifrost() {
    return this.bifrost.syncConfiguredProvidersToBifrost();
  }

  @Roles('admin')
  @Post('models/config/reset')
  @ApiOperation({ summary: '清除线上覆盖配置并恢复为 .env 默认注入的模型种子（仅管理员）' })
  resetModelsConfig() {
    return this.modelCatalog.resetToEnvSeed();
  }

  @Roles('admin')
  @Get('models/virtual-keys')
  @ApiOperation({ summary: '列出 Bifrost Virtual Keys（仅管理员）' })
  listVirtualKeys() {
    return this.bifrost.listVirtualKeys();
  }

  @Roles('admin')
  @Post('models/virtual-keys')
  @ApiOperation({ summary: '创建 Bifrost Virtual Key（仅管理员）' })
  createVirtualKey(@Body() body: Record<string, unknown>) {
    return this.bifrost.createVirtualKey(body);
  }

  @Roles('admin')
  @Delete('models/virtual-keys/:id')
  @ApiOperation({ summary: '删除 Bifrost Virtual Key（仅管理员）' })
  deleteVirtualKey(@Param('id') id: string) {
    return this.bifrost.deleteVirtualKey(id);
  }

  // ==================== PostgreSQL Trace Observability ====================

  @Get('traces')
  @ApiOperation({ summary: '查询 PostgreSQL 调用链路（普通用户仅查本人，管理员可查全局）' })
  listTraces(
    @CurrentUser() user: AuthenticatedUser,
    @Query('userId') requestedUserId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('agentId') agentId?: string,
    @Query('tags') tags?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const effectiveUserId = isAdminUser(user) ? requestedUserId : user.id;
    return this.traceStore.listTraces({
      userId: effectiveUserId,
      sessionId,
      agentId,
      tags,
      status,
      search,
      from,
      to,
      page: parsePositiveInt(page, 1),
      limit: parsePositiveInt(limit, 20, 100),
    });
  }

  @Get('traces/:traceId')
  @ApiOperation({ summary: '查看单条 Trace 详情（含 Observations 调用树与时间轴瀑布流）' })
  async getTrace(@CurrentUser() user: AuthenticatedUser, @Param('traceId') traceId: string) {
    const trace = await this.traceStore.getTrace(traceId);
    if (!isAdminUser(user) && trace.userId && trace.userId !== user.id) {
      throw new ForbiddenException('You can only inspect your own traces.');
    }
    return trace;
  }
}
