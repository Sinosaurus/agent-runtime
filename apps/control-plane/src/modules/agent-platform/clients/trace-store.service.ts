import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Pool } from 'pg';
import { loadAgentPlatformConfig } from '../agent-platform.config';

const TRACE_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS agent_traces (
    trace_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    user_id TEXT,
    session_id TEXT,
    tenant_id TEXT,
    agent_id TEXT,
    run_id TEXT,
    mode TEXT,
    model TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    level TEXT NOT NULL DEFAULT 'DEFAULT',
    status_message TEXT,
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    input JSONB,
    output JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    total_cost_usd DOUBLE PRECISION,
    num_turns INTEGER,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ,
    latency_ms INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS agent_observations (
    span_id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL REFERENCES agent_traces(trace_id) ON DELETE CASCADE,
    parent_span_id TEXT,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'SPAN',
    status TEXT NOT NULL DEFAULT 'OK',
    level TEXT NOT NULL DEFAULT 'DEFAULT',
    status_message TEXT,
    model TEXT,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ,
    latency_ms INTEGER,
    input JSONB,
    output JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    total_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    total_cost_usd DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_traces_start_time ON agent_traces (start_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_traces_user_time ON agent_traces (user_id, start_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_traces_session_time ON agent_traces (session_id, start_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_traces_agent_time ON agent_traces (agent_id, start_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_traces_status_time ON agent_traces (status, start_time DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_traces_tags_gin ON agent_traces USING GIN (tags)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_observations_trace_start ON agent_observations (trace_id, start_time ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_observations_parent ON agent_observations (parent_span_id)`,
];

export interface ListTracesParams {
  userId?: string;
  sessionId?: string;
  agentId?: string;
  tags?: string;
  status?: string;
  search?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface TraceObservationDto {
  id: string;
  traceId: string;
  parentObservationId: string | null;
  name: string;
  type: string;
  status: string;
  level: string;
  statusMessage: string | null;
  model: string | null;
  startTime: string;
  endTime: string | null;
  latencyMs: number | null;
  latency: number | null;
  input: unknown;
  output: unknown;
  metadata: Record<string, unknown>;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  totalCostUsd: number | null;
}

function extractPreview(value: unknown, maxLen = 140): string {
  if (value === null || value === undefined) return '';
  let text = '';
  if (typeof value === 'string') {
    text = value;
  } else if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.prompt === 'string') {
      text = obj.prompt;
    } else if (typeof obj.text === 'string') {
      text = obj.text;
    } else {
      text = JSON.stringify(value);
    }
  } else {
    text = String(value);
  }
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen)}…` : normalized;
}

function toIsoString(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const str = String(val);
  return str || null;
}

function isDatabaseNotExistError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  const msg = (err as { message?: string }).message ?? '';
  return code === '3D000' || /database ".*" does not exist/i.test(msg);
}

function buildSslConfig(ssl: boolean): { rejectUnauthorized: boolean } | undefined {
  if (!ssl) return undefined;
  const rejectUnauthorized = process.env.TRACE_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false';
  return { rejectUnauthorized };
}

/**
 * 若目标数据库（例如 agent_trace）尚未创建，自动连 postgres 维护库执行 CREATE DATABASE。
 */
async function tryAutoCreateDatabase(connectionString: string, ssl: boolean): Promise<boolean> {
  try {
    const parsed = new URL(connectionString);
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    if (!dbName || dbName === 'postgres' || !/^[a-zA-Z0-9_-]+$/.test(dbName)) {
      return false;
    }
    parsed.pathname = '/postgres';
    const adminPool = new Pool({
      connectionString: parsed.toString(),
      ssl: buildSslConfig(ssl),
      max: 1,
      connectionTimeoutMillis: 4_000,
    });
    adminPool.on('error', () => undefined);
    try {
      await adminPool.query(`CREATE DATABASE "${dbName}"`);
      return true;
    } catch (err) {
      // 42P04 = duplicate_database（并发创建成功）
      if ((err as { code?: string })?.code === '42P04') return true;
      return false;
    } finally {
      await adminPool.end().catch(() => undefined);
    }
  } catch {
    return false;
  }
}

@Injectable()
export class TraceStoreService implements OnModuleDestroy {
  private readonly logger = new Logger(TraceStoreService.name);
  private pool: Pool | null = null;
  private activeUrl = '';
  private activeSsl = false;
  private schemaEnsured = false;
  private schemaPromise: Promise<void> | null = null;

  private getPool(): Pool | null {
    const { traceDatabaseUrl, traceDatabaseSsl } = loadAgentPlatformConfig();
    if (!traceDatabaseUrl) return null;

    if (this.pool && this.activeUrl === traceDatabaseUrl && this.activeSsl === traceDatabaseSsl) {
      return this.pool;
    }

    if (this.pool) {
      void this.pool.end().catch(() => undefined);
      this.schemaEnsured = false;
      this.schemaPromise = null;
    }

    this.activeUrl = traceDatabaseUrl;
    this.activeSsl = traceDatabaseSsl;
    this.pool = new Pool({
      connectionString: traceDatabaseUrl,
      ssl: buildSslConfig(traceDatabaseSsl),
      max: 10,
      connectionTimeoutMillis: 4_000,
      idleTimeoutMillis: 30_000,
      application_name: 'agent-control-plane-trace',
    });
    this.pool.on('error', () => undefined);
    return this.pool;
  }

  private async ensureSchema(pool: Pool): Promise<void> {
    if (this.schemaEnsured) return;
    if (!this.schemaPromise) {
      this.schemaPromise = (async () => {
        try {
          await pool.query(TRACE_SCHEMA_STATEMENTS.join(';\n'));
        } catch (err) {
          if (isDatabaseNotExistError(err)) {
            const created = await tryAutoCreateDatabase(this.activeUrl, this.activeSsl);
            if (created) {
              await pool.query(TRACE_SCHEMA_STATEMENTS.join(';\n'));
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }
        this.schemaEnsured = true;
      })().catch((err) => {
        this.schemaPromise = null;
        throw err;
      });
    }
    await this.schemaPromise;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end().catch(() => undefined);
      this.pool = null;
    }
  }

  async checkHealth(): Promise<{ ok: boolean; detail?: unknown }> {
    const pool = this.getPool();
    if (!pool) {
      return { ok: false, detail: 'TRACE_DATABASE_URL not configured' };
    }
    try {
      await this.ensureSchema(pool);
      await pool.query('SELECT 1');
      return { ok: true, detail: { engine: 'postgresql' } };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  }

  async listTraces(params: ListTracesParams) {
    const page = Number.isFinite(params.page) ? Math.max(1, Math.trunc(params.page!)) : 1;
    const limit = Number.isFinite(params.limit)
      ? Math.min(100, Math.max(1, Math.trunc(params.limit!)))
      : 20;
    const pool = this.getPool();

    const emptySummary = {
      totalTraces: 0,
      errorCount: 0,
      avgLatencyMs: 0,
      totalTokens: 0,
      totalCostUsd: 0,
    };

    if (!pool) {
      return {
        configured: false,
        connected: false,
        data: [],
        meta: { page, limit, totalItems: 0, totalPages: 0 },
        summary: emptySummary,
      };
    }

    try {
      await this.ensureSchema(pool);

      const conditions: string[] = [];
      const values: unknown[] = [];

      if (params.userId?.trim()) {
        values.push(params.userId.trim());
        conditions.push(`t.user_id = $${values.length}`);
      }
      if (params.sessionId?.trim()) {
        values.push(params.sessionId.trim());
        conditions.push(`t.session_id = $${values.length}`);
      }
      if (params.agentId?.trim()) {
        values.push(params.agentId.trim());
        conditions.push(`t.agent_id = $${values.length}`);
      }
      if (params.status?.trim()) {
        values.push(params.status.trim());
        conditions.push(`t.status = $${values.length}`);
      }
      if (params.tags?.trim()) {
        const tagList = params.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        if (tagList.length > 0) {
          values.push(JSON.stringify(tagList));
          conditions.push(`t.tags @> $${values.length}::jsonb`);
        }
      }
      if (params.search?.trim()) {
        values.push(`%${params.search.trim()}%`);
        const p = `$${values.length}`;
        conditions.push(
          `(t.name ILIKE ${p} OR t.trace_id ILIKE ${p} OR COALESCE(t.session_id, '') ILIKE ${p} OR COALESCE(t.agent_id, '') ILIKE ${p} OR COALESCE(t.status_message, '') ILIKE ${p})`,
        );
      }
      if (params.from?.trim()) {
        values.push(params.from.trim());
        conditions.push(`t.start_time >= $${values.length}::timestamptz`);
      }
      if (params.to?.trim()) {
        values.push(params.to.trim());
        conditions.push(`t.start_time <= $${values.length}::timestamptz`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const offset = (page - 1) * limit;

      const [rowsRes, aggRes] = await Promise.all([
        pool.query(
          `SELECT
            t.trace_id,
            t.name,
            t.user_id,
            t.session_id,
            t.tenant_id,
            t.agent_id,
            t.run_id,
            t.mode,
            t.model,
            t.status,
            t.level,
            t.status_message,
            t.tags,
            t.input,
            t.output,
            t.prompt_tokens,
            t.completion_tokens,
            t.total_tokens,
            t.cache_read_tokens,
            t.cache_write_tokens,
            t.total_cost_usd,
            t.num_turns,
            t.start_time,
            t.end_time,
            t.latency_ms
          FROM agent_traces t
          ${whereClause}
          ORDER BY t.start_time DESC
          LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
          [...values, limit, offset],
        ),
        pool.query(
          `SELECT
            COUNT(*)::int AS total_traces,
            COUNT(*) FILTER (WHERE t.status = 'failed' OR t.level = 'ERROR')::int AS error_count,
            COALESCE(AVG(t.latency_ms), 0)::double precision AS avg_latency_ms,
            COALESCE(SUM(t.total_tokens), 0)::bigint AS total_tokens,
            COALESCE(SUM(t.total_cost_usd), 0)::double precision AS total_cost_usd
          FROM agent_traces t
          ${whereClause}`,
          values,
        ),
      ]);

      // 单次批量聚合本页 Trace 的 Observation 计数，替代逐行相关子查询
      const pageTraceIds = rowsRes.rows.map((r) => String(r.trace_id));
      const obsCountMap = new Map<string, number>();
      if (pageTraceIds.length > 0) {
        const obsCountRes = await pool.query(
          `SELECT trace_id, COUNT(*)::int AS cnt
           FROM agent_observations
           WHERE trace_id = ANY($1::text[])
           GROUP BY trace_id`,
          [pageTraceIds],
        );
        for (const r of obsCountRes.rows) {
          obsCountMap.set(String(r.trace_id), Number(r.cnt ?? 0));
        }
      }

      const agg = aggRes.rows[0] ?? {};
      const totalItems = Number(agg.total_traces ?? 0);
      const totalPages = totalItems > 0 ? Math.ceil(totalItems / limit) : 0;

      const data = rowsRes.rows.map((row) => {
        const latencyMs =
          row.latency_ms !== null && row.latency_ms !== undefined ? Number(row.latency_ms) : null;
        return {
          id: String(row.trace_id),
          name: String(row.name),
          userId: row.user_id ?? null,
          sessionId: row.session_id ?? null,
          tenantId: row.tenant_id ?? null,
          agentId: row.agent_id ?? null,
          runId: row.run_id ?? null,
          mode: row.mode ?? null,
          model: row.model ?? null,
          status: String(row.status ?? 'completed'),
          level: String(row.level ?? 'DEFAULT'),
          statusMessage: row.status_message ?? null,
          tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
          inputPreview: extractPreview(row.input),
          outputPreview: extractPreview(row.output),
          promptTokens: Number(row.prompt_tokens ?? 0),
          completionTokens: Number(row.completion_tokens ?? 0),
          totalTokens: Number(row.total_tokens ?? 0),
          cacheReadTokens: Number(row.cache_read_tokens ?? 0),
          cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
          totalCostUsd:
            row.total_cost_usd !== null && row.total_cost_usd !== undefined
              ? Number(row.total_cost_usd)
              : null,
          numTurns:
            row.num_turns !== null && row.num_turns !== undefined ? Number(row.num_turns) : null,
          observationCount: obsCountMap.get(String(row.trace_id)) ?? 0,
          latencyMs,
          latency: latencyMs !== null ? latencyMs / 1000 : null,
          timestamp: toIsoString(row.start_time),
          endTime: toIsoString(row.end_time),
        };
      });

      return {
        configured: true,
        connected: true,
        data,
        meta: { page, limit, totalItems, totalPages },
        summary: {
          totalTraces: totalItems,
          errorCount: Number(agg.error_count ?? 0),
          avgLatencyMs: Math.round(Number(agg.avg_latency_ms ?? 0)),
          totalTokens: Number(agg.total_tokens ?? 0),
          totalCostUsd: Number(agg.total_cost_usd ?? 0),
        },
      };
    } catch (error) {
      return {
        configured: true,
        connected: false,
        error: error instanceof Error ? error.message : String(error),
        data: [],
        meta: { page, limit, totalItems: 0, totalPages: 0 },
        summary: emptySummary,
      };
    }
  }

  async getTrace(traceId: string) {
    const pool = this.getPool();
    if (!pool) {
      throw new NotFoundException('Trace store is not configured (TRACE_DATABASE_URL is empty)');
    }

    try {
      await this.ensureSchema(pool);

      const [traceRes, obsRes] = await Promise.all([
        pool.query(`SELECT * FROM agent_traces WHERE trace_id = $1`, [traceId]),
        pool.query(
          `SELECT * FROM agent_observations
           WHERE trace_id = $1
           ORDER BY start_time ASC, span_id ASC`,
          [traceId],
        ),
      ]);

      if (traceRes.rows.length === 0) {
        throw new NotFoundException(`Trace not found: ${traceId}`);
      }

      const row = traceRes.rows[0];
      const latencyMs =
        row.latency_ms !== null && row.latency_ms !== undefined ? Number(row.latency_ms) : null;

      const observations: TraceObservationDto[] = obsRes.rows.map((o) => {
        const oLatencyMs =
          o.latency_ms !== null && o.latency_ms !== undefined ? Number(o.latency_ms) : null;
        return {
          id: String(o.span_id),
          traceId: String(o.trace_id),
          parentObservationId: o.parent_span_id ? String(o.parent_span_id) : null,
          name: String(o.name),
          type: String(o.type ?? 'SPAN'),
          status: String(o.status ?? 'OK'),
          level: String(o.level ?? 'DEFAULT'),
          statusMessage: o.status_message ?? null,
          model: o.model ?? null,
          startTime: toIsoString(o.start_time) ?? new Date().toISOString(),
          endTime: toIsoString(o.end_time),
          latencyMs: oLatencyMs,
          latency: oLatencyMs !== null ? oLatencyMs / 1000 : null,
          input: o.input ?? null,
          output: o.output ?? null,
          metadata: (o.metadata && typeof o.metadata === 'object' ? o.metadata : {}) as Record<
            string,
            unknown
          >,
          usage: {
            promptTokens: Number(o.prompt_tokens ?? 0),
            completionTokens: Number(o.completion_tokens ?? 0),
            totalTokens: Number(o.total_tokens ?? 0),
            cacheReadTokens: Number(o.cache_read_tokens ?? 0),
            cacheWriteTokens: Number(o.cache_write_tokens ?? 0),
          },
          totalCostUsd:
            o.total_cost_usd !== null && o.total_cost_usd !== undefined
              ? Number(o.total_cost_usd)
              : null,
        };
      });

      return {
        id: String(row.trace_id),
        name: String(row.name),
        userId: row.user_id ?? null,
        sessionId: row.session_id ?? null,
        tenantId: row.tenant_id ?? null,
        agentId: row.agent_id ?? null,
        runId: row.run_id ?? null,
        mode: row.mode ?? null,
        model: row.model ?? null,
        status: String(row.status ?? 'completed'),
        level: String(row.level ?? 'DEFAULT'),
        statusMessage: row.status_message ?? null,
        tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
        input: row.input ?? null,
        output: row.output ?? null,
        metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<
          string,
          unknown
        >,
        usage: {
          promptTokens: Number(row.prompt_tokens ?? 0),
          completionTokens: Number(row.completion_tokens ?? 0),
          totalTokens: Number(row.total_tokens ?? 0),
          cacheReadTokens: Number(row.cache_read_tokens ?? 0),
          cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
        },
        totalCostUsd:
          row.total_cost_usd !== null && row.total_cost_usd !== undefined
            ? Number(row.total_cost_usd)
            : null,
        numTurns:
          row.num_turns !== null && row.num_turns !== undefined ? Number(row.num_turns) : null,
        latencyMs,
        latency: latencyMs !== null ? latencyMs / 1000 : null,
        timestamp: toIsoString(row.start_time),
        endTime: toIsoString(row.end_time),
        observations,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new ServiceUnavailableException(
        `PostgreSQL trace query failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * 异步记录外部客户端经 control-plane MCP 代理发起的调用链路（写入现有 agent_traces 表）。
   * 失败时静默忽略，不影响主链路转发。
   */
  async recordProxyTrace(entry: {
    traceId: string;
    name: string;
    userId?: string;
    tenantId?: string;
    target: string;
    status: 'completed' | 'failed';
    statusMessage?: string;
    tags?: string[];
    input?: unknown;
    output?: unknown;
    metadata?: Record<string, unknown>;
    startTime: Date;
    endTime: Date;
    latencyMs: number;
  }): Promise<void> {
    const pool = this.getPool();
    if (!pool) return;

    try {
      await this.ensureSchema(pool);
      const level = entry.status === 'failed' ? 'ERROR' : 'DEFAULT';
      await pool.query(
        `INSERT INTO agent_traces (
          trace_id, name, user_id, tenant_id, agent_id, mode, status, level,
          status_message, tags, input, output, metadata,
          start_time, end_time, latency_ms
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb,
          $14::timestamptz, $15::timestamptz, $16
        )
        ON CONFLICT (trace_id) DO NOTHING`,
        [
          entry.traceId,
          entry.name,
          entry.userId ?? null,
          entry.tenantId ?? 'default',
          `mcp:${entry.target}`,
          'mcp-proxy',
          entry.status,
          level,
          entry.statusMessage ?? null,
          JSON.stringify(entry.tags ?? ['mcp-proxy']),
          entry.input !== undefined ? JSON.stringify(entry.input) : null,
          entry.output !== undefined ? JSON.stringify(entry.output) : null,
          JSON.stringify(entry.metadata ?? {}),
          entry.startTime.toISOString(),
          entry.endTime.toISOString(),
          Math.max(0, Math.round(entry.latencyMs)),
        ],
      );
    } catch (error) {
      // 审计写入失败不阻塞对外 MCP 转发，但输出告警便于排查
      this.logger.warn(
        `Failed to record MCP proxy trace (${entry.traceId}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
