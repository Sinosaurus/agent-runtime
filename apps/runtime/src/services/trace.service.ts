import { randomBytes } from 'node:crypto';
import {
  SpanStatusCode,
  context as otelContext,
  trace as otelTrace,
  type Attributes,
  type Context,
  type HrTime,
  type Span,
} from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ClaudeAgentSDKInstrumentation } from '@arizeai/openinference-instrumentation-claude-agent-sdk';
import * as ClaudeAgentSDKModule from '@anthropic-ai/claude-agent-sdk';
import { Pool } from 'pg';
import { config } from '../config.js';
import { logJson } from '../utils/logger.js';
import { maskPayload } from '../utils/masking.util.js';
import { TRACE_SCHEMA_STATEMENTS } from './trace-schema.js';

export type ObservationType = 'AGENT' | 'GENERATION' | 'TOOL' | 'SPAN' | 'EVENT';
export type ObservationLevel = 'DEFAULT' | 'WARNING' | 'ERROR';

export interface ChildSpanHandle {
  spanId: string;
  end(params?: {
    output?: unknown;
    status?: 'OK' | 'ERROR';
    level?: ObservationLevel;
    error?: string;
    metadata?: Record<string, unknown>;
    usage?: Record<string, unknown>;
    costUsd?: number;
  }): void;
}

export interface TraceHandle {
  traceId: string;
  spanId: string;
  runWithContext<T>(fn: () => Promise<T>): Promise<T>;
  startChildSpan(params: {
    name: string;
    type?: ObservationType;
    model?: string;
    input?: unknown;
    metadata?: Record<string, unknown>;
  }): ChildSpanHandle;
  recordGeneration(params: {
    name: string;
    model?: string;
    input?: unknown;
    output?: unknown;
    startTimeMs: number;
    endTimeMs: number;
    usage?: Record<string, unknown>;
    costUsd?: number;
    status?: 'OK' | 'ERROR';
    error?: string;
    metadata?: Record<string, unknown>;
  }): void;
  finish(params: {
    output: unknown;
    status: 'completed' | 'failed' | 'aborted';
    error?: string;
    usage?: Record<string, unknown>;
    costUsd?: number;
    numTurns?: number;
  }): Promise<void>;
}

interface ObservationRow {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  name: string;
  type: ObservationType;
  status: 'OK' | 'ERROR' | 'UNSET';
  level: ObservationLevel;
  statusMessage: string | null;
  model: string | null;
  startTime: Date;
  endTime: Date | null;
  latencyMs: number | null;
  input: unknown;
  output: unknown;
  metadata: Record<string, unknown>;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  totalCostUsd: number | null;
}

const TRACER_SCOPE_NAME = '@agent-runtime/trace';
const OPENINFERENCE_SCOPE_NAME = '@arizeai/openinference-instrumentation-claude-agent-sdk';
const ALLOWED_SCOPES = new Set([TRACER_SCOPE_NAME, OPENINFERENCE_SCOPE_NAME]);

const RESERVED_ATTR_KEYS = new Set([
  'input.value',
  'input.mime_type',
  'output.value',
  'output.mime_type',
  'agent.input',
  'agent.output',
  'agent.metadata',
  'agent.observation.type',
  'agent.level',
  'agent.model',
  'openinference.span.kind',
  'llm.model_name',
  'llm.token_count.prompt',
  'llm.token_count.completion',
  'llm.token_count.total',
  'llm.token_count.prompt_details.cache_read',
  'llm.token_count.prompt_details.cache_write',
  'llm.cost.total',
  'tool.parameters',
]);

function hrTimeToMs(hr: HrTime): number {
  return hr[0] * 1000 + hr[1] / 1_000_000;
}

function safeParseJsonOrString(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return maskPayload(value);
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return maskPayload(JSON.parse(trimmed));
    } catch {
      return maskPayload(value);
    }
  }
  return maskPayload(value);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toIntOrNull(value: unknown): number | null {
  const n = toFiniteNumber(value);
  return n === null ? null : Math.max(0, Math.round(n));
}

function extractUsageNumbers(usage?: Record<string, unknown>): {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
} {
  if (!usage) {
    return {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
  }
  const rawInput = toIntOrNull(usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokens) ?? 0;
  const cacheRead =
    toIntOrNull(usage.cache_read_input_tokens ?? usage.cacheReadTokens) ?? 0;
  const cacheWrite =
    toIntOrNull(usage.cache_creation_input_tokens ?? usage.cacheWriteTokens) ?? 0;
  const completion =
    toIntOrNull(usage.output_tokens ?? usage.completion_tokens ?? usage.completionTokens) ?? 0;
  const prompt = rawInput + cacheRead + cacheWrite;
  const explicitTotal = toIntOrNull(usage.total_tokens ?? usage.totalTokens);
  const total = explicitTotal !== null && explicitTotal >= prompt + completion
    ? explicitTotal
    : prompt + completion;

  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  };
}

function resolveObservationType(attrs: Attributes): ObservationType {
  const explicit = attrs['agent.observation.type'];
  if (
    explicit === 'AGENT' ||
    explicit === 'GENERATION' ||
    explicit === 'TOOL' ||
    explicit === 'SPAN' ||
    explicit === 'EVENT'
  ) {
    return explicit;
  }
  const oiKind = String(attrs['openinference.span.kind'] ?? '').toUpperCase();
  if (oiKind === 'AGENT') return 'AGENT';
  if (oiKind === 'LLM') return 'GENERATION';
  if (oiKind === 'TOOL') return 'TOOL';
  if (oiKind === 'CHAIN' || oiKind === 'RETRIEVER' || oiKind === 'EMBEDDING' || oiKind === 'RERANKER') {
    return 'SPAN';
  }
  return 'SPAN';
}

function extractParentSpanId(span: ReadableSpan): string | null {
  const fromContext = span.parentSpanContext?.spanId;
  if (fromContext && /^[0-9a-f]{16}$/i.test(fromContext) && fromContext !== '0000000000000000') {
    return fromContext;
  }
  const legacy = (span as unknown as { parentSpanId?: string }).parentSpanId;
  if (legacy && /^[0-9a-f]{16}$/i.test(legacy) && legacy !== '0000000000000000') {
    return legacy;
  }
  return null;
}

function convertSpanToRow(span: ReadableSpan): ObservationRow {
  const attrs = span.attributes || {};
  const startMs = hrTimeToMs(span.startTime);
  const endMs = hrTimeToMs(span.endTime);
  const latencyMs = endMs >= startMs ? Math.round(endMs - startMs) : 0;

  const isError = span.status.code === SpanStatusCode.ERROR;
  const explicitLevel = attrs['agent.level'];
  const level: ObservationLevel = isError
    ? 'ERROR'
    : explicitLevel === 'WARNING' || explicitLevel === 'ERROR' || explicitLevel === 'DEFAULT'
      ? explicitLevel
      : 'DEFAULT';

  let statusMessage = span.status.message || null;
  if (!statusMessage && isError && span.events.length > 0) {
    const exc = span.events.find((e) => e.name === 'exception');
    const msg = exc?.attributes?.['exception.message'];
    if (typeof msg === 'string' && msg) statusMessage = msg;
  }

  const rawInput =
    attrs['agent.input'] ?? attrs['input.value'] ?? attrs['tool.parameters'] ?? null;
  const rawOutput = attrs['agent.output'] ?? attrs['output.value'] ?? null;

  const metadata: Record<string, unknown> = {};
  if (typeof attrs['agent.metadata'] === 'string') {
    const parsedMeta = safeParseJsonOrString(attrs['agent.metadata']);
    if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) {
      Object.assign(metadata, parsedMeta as Record<string, unknown>);
    }
  }
  for (const [key, val] of Object.entries(attrs)) {
    if (RESERVED_ATTR_KEYS.has(key) || val === undefined) continue;
    metadata[key] = maskPayload(val);
  }

  const modelVal = attrs['llm.model_name'] ?? attrs['agent.model'];
  const promptTokens = toIntOrNull(attrs['llm.token_count.prompt']);
  const completionTokens = toIntOrNull(attrs['llm.token_count.completion']);
  const totalTokens = toIntOrNull(attrs['llm.token_count.total']);
  const cacheReadTokens = toIntOrNull(attrs['llm.token_count.prompt_details.cache_read']);
  const cacheWriteTokens = toIntOrNull(attrs['llm.token_count.prompt_details.cache_write']);
  const totalCostUsd = toFiniteNumber(attrs['llm.cost.total']);

  return {
    spanId: span.spanContext().spanId,
    traceId: span.spanContext().traceId,
    parentSpanId: extractParentSpanId(span),
    name: span.name,
    type: resolveObservationType(attrs),
    status:
      span.status.code === SpanStatusCode.ERROR
        ? 'ERROR'
        : span.status.code === SpanStatusCode.OK
          ? 'OK'
          : 'UNSET',
    level,
    statusMessage,
    model: typeof modelVal === 'string' && modelVal ? modelVal : null,
    startTime: new Date(startMs),
    endTime: new Date(endMs),
    latencyMs,
    input: safeParseJsonOrString(rawInput),
    output: safeParseJsonOrString(rawOutput),
    metadata,
    promptTokens,
    completionTokens,
    totalTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalCostUsd,
  };
}

/**
 * 自定义 OpenTelemetry SpanProcessor：将 Agent / OpenInference 链路 Span 批量持久化至 PostgreSQL
 */
class PostgresSpanProcessor implements SpanProcessor {
  private readonly queue: ObservationRow[] = [];
  private readonly flushTimer: NodeJS.Timeout;
  private flushing: Promise<void> | null = null;
  private isShutdown = false;

  constructor(
    private readonly pool: Pool,
    private readonly batchSize = 20,
    flushIntervalMs = 2_000,
  ) {
    this.flushTimer = setInterval(() => {
      void this.forceFlush();
    }, flushIntervalMs);
    this.flushTimer.unref();
  }

  onStart(_span: Span, _parentContext: Context): void {
    // Span 结束时批量落盘
  }

  onEnd(span: ReadableSpan): void {
    if (this.isShutdown) return;
    if (!ALLOWED_SCOPES.has(span.instrumentationScope.name)) return;
    this.queue.push(convertSpanToRow(span));
    if (this.queue.length >= this.batchSize) {
      void this.forceFlush();
    }
  }

  enqueueObservation(row: ObservationRow): void {
    if (this.isShutdown) return;
    this.queue.push(row);
    if (this.queue.length >= this.batchSize) {
      void this.forceFlush();
    }
  }

  async forceFlush(): Promise<void> {
    if (this.flushing) {
      await this.flushing;
    }
    if (this.queue.length === 0) return;

    const batch = this.queue.splice(0, this.queue.length);
    const run = this.writeBatch(batch).catch((err: unknown) => {
      logJson('error', 'pg trace observation batch flush failed', {
        batchSize: batch.length,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    this.flushing = run;
    try {
      await run;
    } finally {
      if (this.flushing === run) {
        this.flushing = null;
      }
    }
  }

  private async writeBatch(rows: ObservationRow[]): Promise<void> {
    if (rows.length === 0) return;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 兜底确保父 trace 记录已存在，避免极端并发下触发外键约束错误
      const traceIds = Array.from(new Set(rows.map((r) => r.traceId)));
      await Promise.all(
        traceIds.map((traceId) => {
          const first = rows.find((r) => r.traceId === traceId)!;
          return client.query(
            `INSERT INTO agent_traces (trace_id, name, status, start_time)
             VALUES ($1, $2, 'running', $3)
             ON CONFLICT (trace_id) DO NOTHING`,
            [traceId, first.name, first.startTime],
          );
        }),
      );

      await Promise.all(
        rows.map((row) =>
          client.query(
            `INSERT INTO agent_observations (
              span_id, trace_id, parent_span_id, name, type, status, level, status_message,
              model, start_time, end_time, latency_ms, input, output, metadata,
              prompt_tokens, completion_tokens, total_tokens, cache_read_tokens, cache_write_tokens, total_cost_usd
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8,
              $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb,
              $16, $17, $18, $19, $20, $21
            )
            ON CONFLICT (span_id) DO UPDATE SET
              parent_span_id = COALESCE(EXCLUDED.parent_span_id, agent_observations.parent_span_id),
              name = EXCLUDED.name,
              type = EXCLUDED.type,
              status = EXCLUDED.status,
              level = EXCLUDED.level,
              status_message = EXCLUDED.status_message,
              model = COALESCE(EXCLUDED.model, agent_observations.model),
              end_time = EXCLUDED.end_time,
              latency_ms = EXCLUDED.latency_ms,
              input = COALESCE(EXCLUDED.input, agent_observations.input),
              output = COALESCE(EXCLUDED.output, agent_observations.output),
              metadata = agent_observations.metadata || EXCLUDED.metadata,
              prompt_tokens = COALESCE(EXCLUDED.prompt_tokens, agent_observations.prompt_tokens),
              completion_tokens = COALESCE(EXCLUDED.completion_tokens, agent_observations.completion_tokens),
              total_tokens = COALESCE(EXCLUDED.total_tokens, agent_observations.total_tokens),
              cache_read_tokens = COALESCE(EXCLUDED.cache_read_tokens, agent_observations.cache_read_tokens),
              cache_write_tokens = COALESCE(EXCLUDED.cache_write_tokens, agent_observations.cache_write_tokens),
              total_cost_usd = COALESCE(EXCLUDED.total_cost_usd, agent_observations.total_cost_usd)`,
            [
              row.spanId,
              row.traceId,
              row.parentSpanId,
              row.name,
              row.type,
              row.status,
              row.level,
              row.statusMessage,
              row.model,
              row.startTime,
              row.endTime,
              row.latencyMs,
              row.input === null ? null : JSON.stringify(row.input),
              row.output === null ? null : JSON.stringify(row.output),
              JSON.stringify(row.metadata ?? {}),
              row.promptTokens,
              row.completionTokens,
              row.totalTokens,
              row.cacheReadTokens,
              row.cacheWriteTokens,
              row.totalCostUsd,
            ],
          ),
        ),
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async shutdown(): Promise<void> {
    if (this.isShutdown) return;
    clearInterval(this.flushTimer);
    await this.forceFlush();
    this.isShutdown = true;
  }
}

class NoopTraceHandle implements TraceHandle {
  constructor(
    public readonly traceId: string,
    public readonly spanId: string,
  ) {}

  async runWithContext<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  startChildSpan(): ChildSpanHandle {
    return {
      spanId: randomBytes(8).toString('hex'),
      end() {},
    };
  }

  recordGeneration(): void {}

  async finish(): Promise<void> {}
}

function buildPgSslConfig(ssl: boolean): { rejectUnauthorized: boolean } | undefined {
  if (!ssl) return undefined;
  const rejectUnauthorized = process.env.TRACE_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false';
  return { rejectUnauthorized };
}

export class TraceService {
  private readonly pool: Pool | null = null;
  private readonly sdk: NodeSDK | null = null;
  private readonly spanProcessor: PostgresSpanProcessor | null = null;
  private readonly instrumentedSdk: typeof ClaudeAgentSDKModule = ClaudeAgentSDKModule;
  private ready = false;

  constructor() {
    if (config.traceEnabled && config.traceDatabaseUrl) {
      this.pool = new Pool({
        connectionString: config.traceDatabaseUrl,
        ssl: buildPgSslConfig(config.traceDatabaseSsl),
        max: 10,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 30_000,
        application_name: 'agent-runtime-trace',
      });
      this.pool.on('error', (err) => {
        logJson('error', 'pg trace pool idle client error', { error: err.message });
      });

      this.spanProcessor = new PostgresSpanProcessor(this.pool);
      this.sdk = new NodeSDK({
        spanProcessors: [this.spanProcessor],
      });
      this.sdk.start();

      // 必须在 sdk.start() 之后初始化插桩，确保绑定到已注册的 TracerProvider
      const instrumentation = new ClaudeAgentSDKInstrumentation({
        tracerProvider: otelTrace.getTracerProvider(),
      });
      this.instrumentedSdk = instrumentation.manuallyInstrument({
        ...ClaudeAgentSDKModule,
      });

      logJson('info', 'postgresql otel + openinference trace observability enabled');
    } else {
      logJson(
        'info',
        'postgresql trace observability disabled (missing TRACE_DATABASE_URL or TRACE_ENABLED=false)',
      );
    }
  }

  async init(): Promise<void> {
    if (!this.pool) return;
    try {
      try {
        await this.pool.query(TRACE_SCHEMA_STATEMENTS.join(';\n'));
      } catch (err) {
        const code = (err as { code?: string })?.code;
        const msg = (err as { message?: string })?.message ?? '';
        if (code === '3D000' || /database ".*" does not exist/i.test(msg)) {
          const parsed = new URL(config.traceDatabaseUrl);
          const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
          if (dbName && dbName !== 'postgres' && /^[a-zA-Z0-9_-]+$/.test(dbName)) {
            parsed.pathname = '/postgres';
            const adminPool = new Pool({
              connectionString: parsed.toString(),
              ssl: buildPgSslConfig(config.traceDatabaseSsl),
              max: 1,
              connectionTimeoutMillis: 4_000,
            });
            adminPool.on('error', () => undefined);
            try {
              await adminPool.query(`CREATE DATABASE "${dbName}"`);
            } catch (createErr) {
              if ((createErr as { code?: string })?.code !== '42P04') throw createErr;
            } finally {
              await adminPool.end().catch(() => undefined);
            }
            await this.pool.query(TRACE_SCHEMA_STATEMENTS.join(';\n'));
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
      this.ready = true;
      logJson('info', 'postgresql trace schema initialized');
    } catch (err) {
      this.ready = false;
      logJson('error', 'postgresql trace schema initialization failed (tracing degraded)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  get isEnabled(): boolean {
    return Boolean(this.pool && this.sdk && this.spanProcessor && this.ready);
  }

  /**
   * 返回经 OpenInference 自动插桩包装后的 Claude Agent SDK query() 函数
   */
  get query(): typeof ClaudeAgentSDKModule.query {
    return this.instrumentedSdk.query;
  }

  startTrace(params: {
    name: string;
    input: unknown;
    sessionId?: string;
    userId?: string;
    tenantId?: string;
    agentId?: string;
    runId?: string;
    mode?: string;
    model?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }): TraceHandle {
    if (!this.pool || !this.sdk || !this.spanProcessor || !this.ready) {
      return new NoopTraceHandle(
        randomBytes(16).toString('hex'),
        randomBytes(8).toString('hex'),
      );
    }

    const tracer = otelTrace.getTracer(TRACER_SCOPE_NAME, '2.0.0');
    const maskedInput = maskPayload(params.input);
    const maskedMeta = (maskPayload(params.metadata || {}) ?? {}) as Record<string, unknown>;
    const startTime = new Date();

    const rootSpan = tracer.startSpan(params.name, {
      startTime,
      attributes: {
        'agent.observation.type': 'AGENT',
        'agent.input': JSON.stringify(maskedInput),
        'agent.metadata': JSON.stringify(maskedMeta),
        ...(params.model ? { 'agent.model': params.model } : {}),
        ...(params.sessionId ? { 'session.id': params.sessionId } : {}),
        ...(params.userId ? { 'user.id': params.userId } : {}),
        ...(params.agentId ? { 'agent.id': params.agentId } : {}),
        ...(params.runId ? { 'agent.run_id': params.runId } : {}),
      },
    });

    const traceId = rootSpan.spanContext().traceId;
    const spanId = rootSpan.spanContext().spanId;
    const pool = this.pool;
    const spanProcessor = this.spanProcessor;

    // 异步写入 running 状态主记录，确保外键前置满足并支持实时观测
    const initPromise = pool
      .query(
        `INSERT INTO agent_traces (
          trace_id, name, user_id, session_id, tenant_id, agent_id, run_id, mode, model,
          status, level, tags, input, metadata, start_time
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9,
          'running', 'DEFAULT', $10::jsonb, $11::jsonb, $12::jsonb, $13
        )
        ON CONFLICT (trace_id) DO UPDATE SET
          name = EXCLUDED.name,
          user_id = COALESCE(EXCLUDED.user_id, agent_traces.user_id),
          session_id = COALESCE(EXCLUDED.session_id, agent_traces.session_id),
          tenant_id = COALESCE(EXCLUDED.tenant_id, agent_traces.tenant_id),
          agent_id = COALESCE(EXCLUDED.agent_id, agent_traces.agent_id),
          run_id = COALESCE(EXCLUDED.run_id, agent_traces.run_id),
          mode = COALESCE(EXCLUDED.mode, agent_traces.mode),
          model = COALESCE(EXCLUDED.model, agent_traces.model),
          tags = EXCLUDED.tags,
          input = EXCLUDED.input,
          metadata = agent_traces.metadata || EXCLUDED.metadata,
          updated_at = NOW()`,
        [
          traceId,
          params.name,
          params.userId ?? null,
          params.sessionId ?? null,
          params.tenantId ?? null,
          params.agentId ?? null,
          params.runId ?? null,
          params.mode ?? null,
          params.model ?? null,
          JSON.stringify(params.tags ?? []),
          JSON.stringify(maskedInput ?? null),
          JSON.stringify(maskedMeta),
          startTime,
        ],
      )
      .catch((err: unknown) => {
        logJson('error', 'pg trace initial insert failed', {
          traceId,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    let ended = false;
    const rootCtx = otelTrace.setSpan(otelContext.active(), rootSpan);

    return {
      traceId,
      spanId,
      async runWithContext<T>(fn: () => Promise<T>): Promise<T> {
        return otelContext.with(rootCtx, fn);
      },
      startChildSpan(childParams): ChildSpanHandle {
        const parentSpan = otelTrace.getActiveSpan() ?? rootSpan;
        const parentCtx = otelTrace.setSpan(otelContext.active(), parentSpan);
        const childSpan = tracer.startSpan(
          childParams.name,
          {
            attributes: {
              'agent.observation.type': childParams.type ?? 'SPAN',
              ...(childParams.model ? { 'agent.model': childParams.model } : {}),
              ...(childParams.input !== undefined
                ? { 'agent.input': JSON.stringify(maskPayload(childParams.input)) }
                : {}),
              ...(childParams.metadata
                ? { 'agent.metadata': JSON.stringify(maskPayload(childParams.metadata)) }
                : {}),
            },
          },
          parentCtx,
        );
        let childEnded = false;
        return {
          spanId: childSpan.spanContext().spanId,
          end(endParams) {
            if (childEnded) return;
            childEnded = true;
            if (endParams?.output !== undefined) {
              childSpan.setAttribute('agent.output', JSON.stringify(maskPayload(endParams.output)));
            }
            if (endParams?.metadata) {
              childSpan.setAttribute(
                'agent.metadata',
                JSON.stringify(maskPayload(endParams.metadata)),
              );
            }
            if (endParams?.level) {
              childSpan.setAttribute('agent.level', endParams.level);
            }
            if (endParams?.usage) {
              const u = extractUsageNumbers(endParams.usage);
              childSpan.setAttributes({
                'llm.token_count.prompt': u.promptTokens,
                'llm.token_count.completion': u.completionTokens,
                'llm.token_count.total': u.totalTokens,
                'llm.token_count.prompt_details.cache_read': u.cacheReadTokens,
                'llm.token_count.prompt_details.cache_write': u.cacheWriteTokens,
              });
            }
            if (typeof endParams?.costUsd === 'number') {
              childSpan.setAttribute('llm.cost.total', endParams.costUsd);
            }
            if (endParams?.status === 'ERROR' || endParams?.error) {
              childSpan.setStatus({
                code: SpanStatusCode.ERROR,
                message: endParams?.error || 'Span error',
              });
            } else {
              childSpan.setStatus({ code: SpanStatusCode.OK });
            }
            childSpan.end();
          },
        };
      },
      recordGeneration(genParams): void {
        const activeParent = otelTrace.getActiveSpan();
        const parentId = activeParent?.spanContext().spanId || spanId;
        const u = extractUsageNumbers(genParams.usage);
        const start = new Date(genParams.startTimeMs);
        const end = new Date(Math.max(genParams.startTimeMs, genParams.endTimeMs));
        const isErr = genParams.status === 'ERROR' || Boolean(genParams.error);
        spanProcessor.enqueueObservation({
          spanId: randomBytes(8).toString('hex'),
          traceId,
          parentSpanId: parentId,
          name: genParams.name,
          type: 'GENERATION',
          status: isErr ? 'ERROR' : 'OK',
          level: isErr ? 'ERROR' : 'DEFAULT',
          statusMessage: genParams.error ?? null,
          model: genParams.model ?? params.model ?? null,
          startTime: start,
          endTime: end,
          latencyMs: Math.max(0, Math.round(end.getTime() - start.getTime())),
          input: genParams.input !== undefined ? maskPayload(genParams.input) : null,
          output: genParams.output !== undefined ? maskPayload(genParams.output) : null,
          metadata: (maskPayload(genParams.metadata ?? {}) ?? {}) as Record<string, unknown>,
          promptTokens: u.totalTokens > 0 ? u.promptTokens : null,
          completionTokens: u.totalTokens > 0 ? u.completionTokens : null,
          totalTokens: u.totalTokens > 0 ? u.totalTokens : null,
          cacheReadTokens: u.cacheReadTokens > 0 ? u.cacheReadTokens : null,
          cacheWriteTokens: u.cacheWriteTokens > 0 ? u.cacheWriteTokens : null,
          totalCostUsd: typeof genParams.costUsd === 'number' ? genParams.costUsd : null,
        });
      },
      async finish({ output, status, error, usage, costUsd, numTurns }) {
        const endTime = new Date();
        const latencyMs = Math.max(0, endTime.getTime() - startTime.getTime());
        const level: ObservationLevel =
          status === 'failed' ? 'ERROR' : status === 'aborted' ? 'WARNING' : 'DEFAULT';
        const maskedOutput = maskPayload(output);
        const usageNums = extractUsageNumbers(usage);

        if (!ended) {
          ended = true;
          rootSpan.setAttributes({
            'agent.output': JSON.stringify(maskedOutput),
            'agent.level': level,
            'agent.metadata': JSON.stringify(
              maskPayload({
                ...maskedMeta,
                status,
                error,
                usage,
                costUsd,
                numTurns,
              }),
            ),
          });
          if (usageNums.totalTokens > 0) {
            rootSpan.setAttributes({
              'llm.token_count.prompt': usageNums.promptTokens,
              'llm.token_count.completion': usageNums.completionTokens,
              'llm.token_count.total': usageNums.totalTokens,
              'llm.token_count.prompt_details.cache_read': usageNums.cacheReadTokens,
              'llm.token_count.prompt_details.cache_write': usageNums.cacheWriteTokens,
            });
          }
          if (typeof costUsd === 'number') {
            rootSpan.setAttribute('llm.cost.total', costUsd);
          }
          if (status === 'failed') {
            rootSpan.setStatus({ code: SpanStatusCode.ERROR, message: error || 'Agent run failed' });
          } else {
            rootSpan.setStatus({ code: SpanStatusCode.OK });
          }
          rootSpan.end(endTime);
        }

        await initPromise;
        await pool
          .query(
            `UPDATE agent_traces SET
              status = $2,
              level = $3,
              status_message = $4,
              output = $5::jsonb,
              metadata = metadata || $6::jsonb,
              prompt_tokens = GREATEST(prompt_tokens, $7),
              completion_tokens = GREATEST(completion_tokens, $8),
              total_tokens = GREATEST(total_tokens, $9),
              cache_read_tokens = GREATEST(cache_read_tokens, $10),
              cache_write_tokens = GREATEST(cache_write_tokens, $11),
              total_cost_usd = COALESCE($12, total_cost_usd),
              num_turns = COALESCE($13, num_turns),
              end_time = $14,
              latency_ms = $15,
              updated_at = NOW()
            WHERE trace_id = $1`,
            [
              traceId,
              status,
              level,
              error ?? null,
              JSON.stringify(maskedOutput ?? null),
              JSON.stringify(maskPayload({ status, error, numTurns })),
              usageNums.promptTokens,
              usageNums.completionTokens,
              usageNums.totalTokens,
              usageNums.cacheReadTokens,
              usageNums.cacheWriteTokens,
              typeof costUsd === 'number' ? costUsd : null,
              typeof numTurns === 'number' ? numTurns : null,
              endTime,
              latencyMs,
            ],
          )
          .catch((err: unknown) => {
            logJson('error', 'pg trace finish update failed', {
              traceId,
              error: err instanceof Error ? err.message : String(err),
            });
          });

        await spanProcessor.forceFlush();
      },
    };
  }

  async shutdown(): Promise<void> {
    if (this.sdk) {
      await this.sdk.shutdown().catch((err: unknown) => {
        logJson('error', 'otel sdk shutdown failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    if (this.pool) {
      await this.pool.end().catch((err: unknown) => {
        logJson('error', 'pg trace pool close failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }
}
