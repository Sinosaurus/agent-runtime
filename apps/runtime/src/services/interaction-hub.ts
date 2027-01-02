import type { AppConfig } from '../config.js';
import { logJson } from '../utils/logger.js';
import { createRedisClient, type RedisClientLike } from './redis-factory.js';

export interface InteractionDecision {
  decision: 'allow' | 'deny';
  message?: string;
  updatedInput?: Record<string, unknown>;
  answers?: Record<string, string>;
}

interface PendingEntry {
  resolve: (decision: InteractionDecision) => void;
  timer: NodeJS.Timeout;
  sessionId: string;
}

const CHANNEL_PREFIX = 'agent:interaction:';
const KEY_PREFIX = 'agent:interaction:state:';

/**
 * 审批/澄清协调器：
 * - 单节点 (REDIS_MODE=none)：纯进程内 Map，零外部依赖；
 * - 多节点 (REDIS_MODE=cluster/sentinel/standalone)：通过企业集群 Redis Pub/Sub 跨 Pod 唤醒源 Pod。
 */
export class InteractionHub {
  private readonly pending = new Map<string, PendingEntry>();
  private pubClient: RedisClientLike | null = null;
  private subClient: RedisClientLike | null = null;
  private redisReady = false;

  constructor(cfg: AppConfig) {
    this.pubClient = createRedisClient(cfg, 'interaction-pub');
    this.subClient = createRedisClient(cfg, 'interaction-sub');

    if (this.subClient) {
      this.subClient.on('message', (channel: string, payload: string) => {
        if (!channel.startsWith(CHANNEL_PREFIX)) return;
        const interactionId = channel.slice(CHANNEL_PREFIX.length);
        const entry = this.pending.get(interactionId);
        if (!entry) return;
        try {
          const decision = JSON.parse(payload) as InteractionDecision;
          this.resolveLocal(interactionId, decision);
        } catch (err) {
          logJson('error', 'failed to parse interaction pubsub payload', {
            interactionId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    }
  }

  async connect(): Promise<void> {
    if (!this.pubClient || !this.subClient) return;
    await Promise.all([this.pubClient.connect(), this.subClient.connect()]);
    this.redisReady = true;
  }

  async isHealthy(): Promise<boolean> {
    if (!this.pubClient) return true;
    try {
      const pong = await this.pubClient.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async waitForDecision(
    interactionId: string,
    sessionId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<InteractionDecision> {
    if (signal?.aborted) {
      return {
        decision: 'deny',
        message: 'Client disconnected while waiting for interaction',
      };
    }

    if (this.redisReady && this.subClient && this.pubClient) {
      await this.subClient.subscribe(`${CHANNEL_PREFIX}${interactionId}`);
      await this.pubClient.set(
        `${KEY_PREFIX}${interactionId}`,
        JSON.stringify({ sessionId, status: 'pending', createdAt: Date.now() }),
        'PX',
        timeoutMs + 30_000,
      );
    }

    return new Promise<InteractionDecision>((resolve) => {
      const cleanup = () => {
        if (this.redisReady && this.subClient) {
          void this.subClient.unsubscribe(`${CHANNEL_PREFIX}${interactionId}`).catch(() => {});
        }
        if (this.redisReady && this.pubClient) {
          void this.pubClient.del(`${KEY_PREFIX}${interactionId}`).catch(() => {});
        }
      };

      const onAbort = () => {
        finish({
          decision: 'deny',
          message: 'Client disconnected while waiting for interaction',
        });
      };

      const finish = (decision: InteractionDecision) => {
        const entry = this.pending.get(interactionId);
        if (!entry) return;
        clearTimeout(entry.timer);
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        this.pending.delete(interactionId);
        cleanup();
        resolve(decision);
      };

      const timer = setTimeout(() => {
        finish({
          decision: 'deny',
          message: `Interaction ${interactionId} timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);

      this.pending.set(interactionId, {
        resolve: finish,
        timer,
        sessionId,
      });

      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  async submitDecision(
    interactionId: string,
    sessionId: string,
    decision: InteractionDecision,
  ): Promise<{ delivered: boolean; reason?: string }> {
    const local = this.pending.get(interactionId);
    if (local) {
      if (local.sessionId !== sessionId) {
        return { delivered: false, reason: 'Session ID mismatch' };
      }
      this.resolveLocal(interactionId, decision);
      return { delivered: true };
    }

    if (this.redisReady && this.pubClient) {
      const raw = await this.pubClient.get(`${KEY_PREFIX}${interactionId}`);
      if (!raw) {
        return { delivered: false, reason: 'Interaction not found or expired' };
      }
      const meta = JSON.parse(raw) as { sessionId: string };
      if (meta.sessionId !== sessionId) {
        return { delivered: false, reason: 'Session ID mismatch' };
      }
      const receivers = await this.pubClient.publish(
        `${CHANNEL_PREFIX}${interactionId}`,
        JSON.stringify(decision),
      );
      return receivers > 0
        ? { delivered: true }
        : { delivered: false, reason: 'Origin pod no longer listening' };
    }

    return { delivered: false, reason: 'Interaction not found or expired' };
  }

  private resolveLocal(interactionId: string, decision: InteractionDecision): void {
    const entry = this.pending.get(interactionId);
    if (!entry) return;
    entry.resolve(decision);
  }

  async close(): Promise<void> {
    for (const [id] of this.pending) {
      this.resolveLocal(id, {
        decision: 'deny',
        message: 'Server shutting down',
      });
    }
    if (this.subClient) await this.subClient.quit().catch(() => {});
    if (this.pubClient) await this.pubClient.quit().catch(() => {});
  }
}
