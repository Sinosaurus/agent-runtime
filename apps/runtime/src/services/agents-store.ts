import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { logJson } from '../utils/logger.js';

export interface AgentConfigJson {
  name: string;
  description?: string;
  model?: string;
  mode?: 'autonomous' | 'interactive';
  skills?: string[];
  mcpGroup?: string;
  mcpToken?: string;
  allowedTools?: string[];
  autoApproveTools?: string[];
  maxTurns?: number;
  bifrostApiKey?: string;
}

export interface AgentSummary {
  id: string;
  name: string;
  description?: string;
  model?: string;
  mode: 'autonomous' | 'interactive';
  skills: string[];
  mcpGroup?: string;
  allowedTools?: string[];
  updatedAt: string;
}

export interface AgentDetail extends AgentSummary {
  agentMd: string;
  autoApproveTools?: string[];
  maxTurns?: number;
  hasMcpToken: boolean;
  hasBifrostApiKey: boolean;
}

export interface AgentRuntimeProfile extends AgentDetail {
  mcpToken?: string;
  bifrostApiKey?: string;
}

export interface UpsertAgentInput {
  name: string;
  description?: string;
  agentMd: string;
  model?: string;
  mode?: 'autonomous' | 'interactive';
  skills?: string[];
  mcpGroup?: string;
  mcpToken?: string;
  allowedTools?: string[];
  autoApproveTools?: string[];
  maxTurns?: number;
  bifrostApiKey?: string;
}

const VALID_AGENT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/**
 * 企业级多智能体定义存储（落 PVC: /data/agents/<agentId>/AGENT.md + agent.json）：
 * - 每个智能体拥有独立的 AGENT.md（系统提示词）、Skill 白名单、MCPHub Group、工具白名单、模型与 Bifrost Virtual Key；
 * - 通过 REST API 在线热更新，无需重启 Pod 或重新打包镜像。
 */
export class AgentsStore {
  private readonly agentsDir: string;

  constructor(private readonly cfg: AppConfig) {
    this.agentsDir = cfg.agentsDir;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.agentsDir, { recursive: true });
  }

  validateAgentId(id: string): void {
    if (!VALID_AGENT_ID.test(id)) {
      throw new Error('Invalid agentId: must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$');
    }
  }

  private toPublicDetail(profile: AgentRuntimeProfile): AgentDetail {
    const { mcpToken: _m, bifrostApiKey: _b, ...pub } = profile;
    return pub;
  }

  async listAgents(): Promise<AgentSummary[]> {
    await fs.mkdir(this.agentsDir, { recursive: true });
    const entries = await fs.readdir(this.agentsDir, { withFileTypes: true });
    const items = await Promise.all(
      entries.map(async (entry): Promise<AgentSummary | null> => {
        if (!entry.isDirectory() || !VALID_AGENT_ID.test(entry.name)) return null;
        const profile = await this.getAgentRuntimeProfile(entry.name);
        if (!profile) return null;
        return {
          id: profile.id,
          name: profile.name,
          description: profile.description,
          model: profile.model,
          mode: profile.mode,
          skills: profile.skills,
          mcpGroup: profile.mcpGroup,
          allowedTools: profile.allowedTools,
          updatedAt: profile.updatedAt,
        };
      }),
    );

    return items
      .filter((item): item is AgentSummary => item !== null)
      .toSorted((a, b) => a.id.localeCompare(b.id));
  }

  async getAgent(id: string): Promise<AgentDetail | null> {
    const profile = await this.getAgentRuntimeProfile(id);
    return profile ? this.toPublicDetail(profile) : null;
  }

  async getAgentRuntimeProfile(id: string): Promise<AgentRuntimeProfile | null> {
    this.validateAgentId(id);
    const dir = path.join(this.agentsDir, id);
    const jsonPath = path.join(dir, 'agent.json');
    const mdPath = path.join(dir, 'AGENT.md');

    try {
      const [stat, rawJson, rawMd] = await Promise.all([
        fs.stat(jsonPath),
        fs.readFile(jsonPath, 'utf8'),
        fs.readFile(mdPath, 'utf8').catch(() => ''),
      ]);
      const parsed = JSON.parse(rawJson) as AgentConfigJson;
      return {
        id,
        name: parsed.name || id,
        description: parsed.description,
        agentMd: rawMd,
        model: parsed.model,
        mode: parsed.mode || 'interactive',
        skills: Array.isArray(parsed.skills) ? parsed.skills : [],
        mcpGroup: parsed.mcpGroup,
        mcpToken: parsed.mcpToken,
        allowedTools: parsed.allowedTools,
        autoApproveTools: parsed.autoApproveTools,
        maxTurns: parsed.maxTurns,
        bifrostApiKey: parsed.bifrostApiKey,
        hasMcpToken: Boolean(parsed.mcpToken),
        hasBifrostApiKey: Boolean(parsed.bifrostApiKey),
        updatedAt: stat.mtime.toISOString(),
      };
    } catch {
      return null;
    }
  }

  async upsertAgent(id: string, input: UpsertAgentInput): Promise<AgentDetail> {
    this.validateAgentId(id);
    const dir = path.join(this.agentsDir, id);
    await fs.mkdir(dir, { recursive: true });

    const existing = await this.getAgentRuntimeProfile(id);
    const jsonPayload: AgentConfigJson = {
      name: input.name,
      description: input.description,
      model: input.model,
      mode: input.mode || 'interactive',
      skills: input.skills ?? [],
      mcpGroup: input.mcpGroup,
      // 未传入密钥时保留已有密钥，传空字符串 "" 时显式清空
      mcpToken: input.mcpToken !== undefined ? input.mcpToken : existing?.mcpToken,
      allowedTools: input.allowedTools,
      autoApproveTools: input.autoApproveTools,
      maxTurns: input.maxTurns,
      bifrostApiKey:
        input.bifrostApiKey !== undefined ? input.bifrostApiKey : existing?.bifrostApiKey,
    };

    await Promise.all([
      fs.writeFile(path.join(dir, 'agent.json'), JSON.stringify(jsonPayload, null, 2), 'utf8'),
      fs.writeFile(path.join(dir, 'AGENT.md'), input.agentMd, 'utf8'),
    ]);

    logJson('info', 'agent profile upserted', {
      agentId: id,
      mcpGroup: jsonPayload.mcpGroup,
      skillsCount: jsonPayload.skills?.length ?? 0,
    });

    const updated = await this.getAgentRuntimeProfile(id);
    if (!updated) {
      throw new Error(`Failed to reload agent profile: ${id}`);
    }
    return this.toPublicDetail(updated);
  }

  async deleteAgent(id: string): Promise<boolean> {
    this.validateAgentId(id);
    const dir = path.join(this.agentsDir, id);
    try {
      await fs.access(dir);
      await fs.rm(dir, { recursive: true, force: true });
      logJson('info', 'agent profile deleted', { agentId: id });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 为指定智能体构建严格隔离的 MCP Server 配置：
   * 仅挂载 /mcp-hub/mcp/<mcpGroup>，绝不透传全局 MCP 端点。
   */
  buildIsolatedMcpServers(profile: AgentRuntimeProfile): Record<string, unknown> {
    if (!profile.mcpGroup || !this.cfg.mcpGatewayUrl) {
      return {};
    }
    const base = this.cfg.mcpGatewayUrl.replace(/\/+$/, '');
    const groupUrl = `${base}/${encodeURIComponent(profile.mcpGroup)}`;
    const token = profile.mcpToken || this.cfg.mcpGatewayToken;
    return {
      'mcp-hub': {
        type: 'http',
        url: groupUrl,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      },
    };
  }
}
