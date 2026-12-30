import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config.js';
import { logJson } from '../utils/logger.js';
import { createRedisClient, type RedisClientLike } from './redis-factory.js';

export interface SessionRecord {
  sessionId: string;
  agentId?: string;
  claudeSessionId?: string;
  workspaceDir: string;
  model?: string;
  mode: 'autonomous' | 'interactive';
  userId?: string;
  tenantId?: string;
  systemPrompt?: string;
  allowedTools?: string[];
  skills?: 'all' | string[];
  mcpServers?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

const SESSION_KEY_PREFIX = 'agent:session:';
const SESSION_TTL_SECONDS = 7 * 24 * 3600;

export class SessionStore {
  private readonly local = new Map<string, SessionRecord>();
  private readonly workspacesRoot: string;
  private redis: RedisClientLike | null = null;
  private redisReady = false;

  constructor(cfg: AppConfig) {
    this.workspacesRoot = cfg.workspacesDir;
    this.redis = createRedisClient(cfg, 'session-store');
  }

  async connect(): Promise<void> {
    await fs.mkdir(this.workspacesRoot, { recursive: true });
    if (this.redis) {
      await this.redis.connect();
      this.redisReady = true;
    }
  }

  private buildWorkspacePath(sessionId: string, agentId?: string): string {
    const safeSession = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (agentId) {
      const safeAgent = agentId.replace(/[^a-zA-Z0-9_-]/g, '_');
      return path.join(this.workspacesRoot, safeAgent, safeSession);
    }
    return path.join(this.workspacesRoot, safeSession);
  }

  async create(params: {
    sessionId?: string;
    agentId?: string;
    model?: string;
    mode: 'autonomous' | 'interactive';
    userId?: string;
    tenantId?: string;
    systemPrompt?: string;
    allowedTools?: string[];
    skills?: 'all' | string[];
    mcpServers?: Record<string, unknown>;
  }): Promise<SessionRecord> {
    const sessionId = params.sessionId || `sess_${randomUUID().replace(/-/g, '')}`;
    const workspaceDir = this.buildWorkspacePath(sessionId, params.agentId);
    await fs.mkdir(workspaceDir, { recursive: true });

    const now = new Date().toISOString();
    const record: SessionRecord = {
      sessionId,
      agentId: params.agentId,
      workspaceDir,
      model: params.model,
      mode: params.mode,
      userId: params.userId,
      tenantId: params.tenantId,
      systemPrompt: params.systemPrompt,
      allowedTools: params.allowedTools,
      skills: params.skills,
      mcpServers: params.mcpServers,
      createdAt: now,
      updatedAt: now,
    };

    await this.save(record);
    return record;
  }

  async get(sessionId: string): Promise<SessionRecord | null> {
    if (this.redisReady && this.redis) {
      const raw = await this.redis.get(`${SESSION_KEY_PREFIX}${sessionId}`);
      if (!raw) return null;
      const rec = JSON.parse(raw) as SessionRecord;
      await fs.mkdir(rec.workspaceDir, { recursive: true });
      return rec;
    }
    return this.local.get(sessionId) || null;
  }

  async save(record: SessionRecord): Promise<void> {
    record.updatedAt = new Date().toISOString();
    this.local.set(record.sessionId, record);
    if (this.redisReady && this.redis) {
      await this.redis.set(
        `${SESSION_KEY_PREFIX}${record.sessionId}`,
        JSON.stringify(record),
        'EX',
        SESSION_TTL_SECONDS,
      );
    }
  }

  async delete(sessionId: string): Promise<boolean> {
    const existing = this.local.get(sessionId);
    const existed = this.local.delete(sessionId);
    let redisDeleted = false;
    if (this.redisReady && this.redis) {
      const count = await this.redis.del(`${SESSION_KEY_PREFIX}${sessionId}`);
      redisDeleted = count > 0;
    }

    // 同步清理磁盘上的隔离工作区，防止 PVC 磁盘被写满
    const wsPath = existing?.workspaceDir || this.buildWorkspacePath(sessionId);
    await fs.rm(wsPath, { recursive: true, force: true }).catch((err: unknown) => {
      logJson('warn', 'failed to remove session workspace directory', {
        sessionId,
        wsPath,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    return existed || redisDeleted;
  }

  /**
   * 定期清理超过 TTL 未活跃的工作区目录，防止长期运行写爆 PVC
   */
  async cleanupExpiredWorkspaces(ttlHours: number): Promise<number> {
    if (ttlHours <= 0) return 0;
    const cutoffMs = Date.now() - ttlHours * 3600 * 1000;
    let removed = 0;

    try {
      const entries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const fullPath = path.join(this.workspacesRoot, entry.name);
        try {
          const stat = await fs.stat(fullPath);
          if (stat.mtimeMs < cutoffMs) {
            await fs.rm(fullPath, { recursive: true, force: true });
            this.local.delete(entry.name);
            removed += 1;
          }
        } catch {
          // ignore concurrent deletion
        }
      }
      if (removed > 0) {
        logJson('info', 'cleaned up expired workspaces', { removed, ttlHours });
      }
    } catch (err) {
      logJson('warn', 'workspace cleanup scan failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return removed;
  }

  async close(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
    }
  }
}
