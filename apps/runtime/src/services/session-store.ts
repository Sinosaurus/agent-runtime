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
const MAX_LOCAL_ENTRIES = 1000;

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

  private setLocalBounded(sessionId: string, record: SessionRecord): void {
    if (this.local.has(sessionId)) {
      this.local.delete(sessionId);
    } else if (this.local.size >= MAX_LOCAL_ENTRIES) {
      const oldestKey = this.local.keys().next().value;
      if (oldestKey !== undefined) {
        this.local.delete(oldestKey);
      }
    }
    this.local.set(sessionId, record);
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
    if (this.redisReady && this.redis) {
      await this.redis.set(
        `${SESSION_KEY_PREFIX}${record.sessionId}`,
        JSON.stringify(record),
        'EX',
        SESSION_TTL_SECONDS,
      );
      return;
    }
    this.setLocalBounded(record.sessionId, record);
  }

  async delete(sessionId: string): Promise<boolean> {
    // 优先通过 get() 从 Redis 读取完整 workspaceDir（含 agentId 子目录），修复多 Pod 删除遗漏 PVC 目录
    const existing = (await this.get(sessionId).catch(() => null)) || this.local.get(sessionId);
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

  private async getLatestMtimeMs(dirPath: string): Promise<number> {
    const stat = await fs.stat(dirPath);
    let latest = stat.mtimeMs;
    const children = await fs.readdir(dirPath, { withFileTypes: true }).catch(() => []);
    const childMtimes = await Promise.all(
      children.map(async (child) => {
        const childPath = path.join(dirPath, child.name);
        try {
          const cStat = await fs.stat(childPath);
          return cStat.mtimeMs;
        } catch {
          return 0;
        }
      }),
    );
    for (const mtime of childMtimes) {
      if (mtime > latest) latest = mtime;
    }
    return latest;
  }

  private async removeIfExpired(
    targetPath: string,
    localKey: string,
    cutoffMs: number,
  ): Promise<number> {
    try {
      const latestMs = await this.getLatestMtimeMs(targetPath);
      if (latestMs < cutoffMs) {
        await fs.rm(targetPath, { recursive: true, force: true });
        this.local.delete(localKey);
        return 1;
      }
    } catch {
      // ignore concurrent deletion
    }
    return 0;
  }

  /**
   * 定期清理超过 TTL 未活跃的工作区目录，防止长期运行写爆 PVC。
   * 兼容两级结构（<agentId>/<sessionId>）与一级结构（<sessionId>），避免误删含活跃会话的智能体父目录。
   */
  async cleanupExpiredWorkspaces(ttlHours: number): Promise<number> {
    if (ttlHours <= 0) return 0;
    const cutoffMs = Date.now() - ttlHours * 3600 * 1000;
    let removed = 0;

    try {
      const topEntries = await fs.readdir(this.workspacesRoot, { withFileTypes: true });
      const counts = await Promise.all(
        topEntries.map(async (entry): Promise<number> => {
          if (!entry.isDirectory()) return 0;
          const fullPath = path.join(this.workspacesRoot, entry.name);

          if (entry.name.startsWith('sess_')) {
            return this.removeIfExpired(fullPath, entry.name, cutoffMs);
          }

          // 顶层为 <agentId> 容器目录，逐个检查其下的 <sessionId> 子目录，绝不直接删除父目录
          try {
            const subEntries = await fs.readdir(fullPath, { withFileTypes: true });
            const subCounts = await Promise.all(
              subEntries.map((sub) => {
                if (!sub.isDirectory()) return Promise.resolve(0);
                return this.removeIfExpired(path.join(fullPath, sub.name), sub.name, cutoffMs);
              }),
            );
            return subCounts.reduce((sum, n) => sum + n, 0);
          } catch {
            return 0;
          }
        }),
      );
      removed = counts.reduce((sum, n) => sum + n, 0);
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
