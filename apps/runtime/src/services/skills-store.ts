import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { logJson } from '../utils/logger.js';

export interface SkillSummary {
  name: string;
  description?: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface SkillDetail extends SkillSummary {
  content: string;
}

const VALID_SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function extractFrontmatterDescription(markdown: string): string | undefined {
  const match = markdown.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return undefined;
  const descLine = match[1]
    .split('\n')
    .find((line) => /^\s*description\s*:/.test(line));
  if (!descLine) return undefined;
  return descLine
    .replace(/^\s*description\s*:\s*/, '')
    .trim()
    .replace(/^['"]|['"]$/g, '');
}

/**
 * 企业级 Skills / SystemPrompt / MCP 热管理存储：
 * - Skills 持久化在 PVC 目录 (${CLAUDE_CONFIG_DIR}/skills/<name>/SKILL.md)，API 写入后立刻生效，无需重启 Pod 或重打镜像；
 * - System Prompt 支持通过 API 在线覆盖（持久化在 ${CLAUDE_CONFIG_DIR}/system-prompt.md），未覆盖时回退 ConfigMap；
 * - MCP Servers 按文件 mtime 自动热重载，并支持自动挂载 Bifrost MCP Gateway 聚合端点。
 */
export class CapabilitiesStore {
  private readonly skillsDir: string;
  private readonly overrideSystemPromptPath: string;
  private mcpCache: { mtimeMs: number; servers: Record<string, unknown> } | null = null;

  constructor(private readonly cfg: AppConfig) {
    this.skillsDir = path.join(cfg.claudeConfigDir, 'skills');
    this.overrideSystemPromptPath = path.join(cfg.claudeConfigDir, 'system-prompt.md');
  }

  async init(): Promise<void> {
    await fs.mkdir(this.skillsDir, { recursive: true });
  }

  validateSkillName(name: string): void {
    if (!VALID_SKILL_NAME.test(name)) {
      throw new Error(
        'Invalid skill name: must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$',
      );
    }
  }

  async listSkills(): Promise<SkillSummary[]> {
    await fs.mkdir(this.skillsDir, { recursive: true });
    const entries = await fs.readdir(this.skillsDir, { withFileTypes: true });
    const results: SkillSummary[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(this.skillsDir, entry.name, 'SKILL.md');
      try {
        const [stat, content] = await Promise.all([
          fs.stat(skillFile),
          fs.readFile(skillFile, 'utf8'),
        ]);
        results.push({
          name: entry.name,
          description: extractFrontmatterDescription(content),
          updatedAt: stat.mtime.toISOString(),
          sizeBytes: stat.size,
        });
      } catch {
        // ignore incomplete directory
      }
    }

    return results.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getSkill(name: string): Promise<SkillDetail | null> {
    this.validateSkillName(name);
    const skillFile = path.join(this.skillsDir, name, 'SKILL.md');
    try {
      const [stat, content] = await Promise.all([
        fs.stat(skillFile),
        fs.readFile(skillFile, 'utf8'),
      ]);
      return {
        name,
        description: extractFrontmatterDescription(content),
        updatedAt: stat.mtime.toISOString(),
        sizeBytes: stat.size,
        content,
      };
    } catch {
      return null;
    }
  }

  async upsertSkill(name: string, content: string): Promise<SkillDetail> {
    this.validateSkillName(name);
    const dir = path.join(this.skillsDir, name);
    const skillFile = path.join(dir, 'SKILL.md');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(skillFile, content, 'utf8');
    const stat = await fs.stat(skillFile);
    logJson('info', 'skill upserted', { skill: name, sizeBytes: stat.size });
    return {
      name,
      description: extractFrontmatterDescription(content),
      updatedAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
      content,
    };
  }

  async deleteSkill(name: string): Promise<boolean> {
    this.validateSkillName(name);
    const dir = path.join(this.skillsDir, name);
    try {
      await fs.access(dir);
      await fs.rm(dir, { recursive: true, force: true });
      logJson('info', 'skill deleted', { skill: name });
      return true;
    } catch {
      return false;
    }
  }

  async getSystemPrompt(): Promise<{ content: string; source: 'pvc-override' | 'configmap' | 'none' }> {
    try {
      const override = (await fs.readFile(this.overrideSystemPromptPath, 'utf8')).trim();
      if (override) return { content: override, source: 'pvc-override' };
    } catch {
      // fall through
    }
    try {
      const cm = (await fs.readFile(this.cfg.defaultSystemPromptFile, 'utf8')).trim();
      if (cm) return { content: cm, source: 'configmap' };
    } catch {
      // fall through
    }
    return { content: '', source: 'none' };
  }

  async setSystemPrompt(content: string): Promise<void> {
    await fs.mkdir(this.cfg.claudeConfigDir, { recursive: true });
    await fs.writeFile(this.overrideSystemPromptPath, content, 'utf8');
    logJson('info', 'default system prompt updated via API', { length: content.length });
  }

  /**
   * 按 mtime 热加载 ConfigMap 挂载的 mcp-servers.json，并合并 Bifrost MCP Gateway 端点（若已配置）
   */
  async getMcpServers(): Promise<Record<string, unknown>> {
    let fileServers: Record<string, unknown> = {};
    try {
      const stat = await fs.stat(this.cfg.mcpConfigFile);
      if (this.mcpCache && this.mcpCache.mtimeMs === stat.mtimeMs) {
        fileServers = this.mcpCache.servers;
      } else {
        const raw = await fs.readFile(this.cfg.mcpConfigFile, 'utf8');
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        fileServers = parsed && typeof parsed === 'object' ? parsed : {};
        this.mcpCache = { mtimeMs: stat.mtimeMs, servers: fileServers };
        logJson('info', 'reloaded mcp-servers.json', { count: Object.keys(fileServers).length });
      }
    } catch {
      fileServers = {};
    }

    const merged: Record<string, unknown> = { ...fileServers };

    // 1. 优先注册独立 MCP 管理网关（如 MCPHub）
    if (this.cfg.mcpGatewayUrl && !merged['mcp-hub']) {
      merged['mcp-hub'] = {
        type: 'http',
        url: this.cfg.mcpGatewayUrl,
        ...(this.cfg.mcpGatewayToken
          ? { headers: { Authorization: `Bearer ${this.cfg.mcpGatewayToken}` } }
          : {}),
      };
    }

    // 2. 兼容历史 Bifrost MCP Gateway 配置
    if (this.cfg.bifrostMcpUrl && !merged['bifrost-llm-gateway']) {
      merged['bifrost-llm-gateway'] = {
        type: 'http',
        url: this.cfg.bifrostMcpUrl,
        ...(this.cfg.anthropicAuthToken
          ? { headers: { Authorization: `Bearer ${this.cfg.anthropicAuthToken}` } }
          : {}),
      };
    }

    return merged;
  }
}
