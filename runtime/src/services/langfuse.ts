import { Langfuse } from 'langfuse';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { logJson } from '../utils/logger.js';
import { maskPayload } from '../utils/masking.util.js';

export interface TraceHandle {
  traceId: string;
  recordToolSpan(params: {
    toolUseId: string;
    toolName: string;
    input: unknown;
    output?: unknown;
    isError?: boolean;
    startTime?: Date;
    endTime?: Date;
  }): void;
  recordAssistantStep(params: {
    stepName: string;
    model?: string;
    input?: unknown;
    output: unknown;
    usage?: {
      input?: number;
      output?: number;
      total?: number;
    };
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

class NoopTraceHandle implements TraceHandle {
  constructor(public readonly traceId: string) {}
  recordToolSpan(): void {}
  recordAssistantStep(): void {}
  async finish(): Promise<void> {}
}

export class LangfuseService {
  private readonly client: Langfuse | null;

  constructor() {
    if (
      config.langfuseEnabled &&
      config.langfuseBaseUrl &&
      config.langfusePublicKey &&
      config.langfuseSecretKey
    ) {
      this.client = new Langfuse({
        baseUrl: config.langfuseBaseUrl,
        publicKey: config.langfusePublicKey,
        secretKey: config.langfuseSecretKey,
        flushAt: 5,
        flushInterval: 2000,
      });
      logJson('info', 'langfuse observability enabled', { baseUrl: config.langfuseBaseUrl });
    } else {
      this.client = null;
      logJson('info', 'langfuse observability disabled (missing baseUrl/keys or LANGFUSE_ENABLED=false)');
    }
  }

  startTrace(params: {
    name: string;
    input: unknown;
    sessionId?: string;
    userId?: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
  }): TraceHandle {
    const traceId = randomUUID();
    if (!this.client) {
      return new NoopTraceHandle(traceId);
    }

    const trace = this.client.trace({
      id: traceId,
      name: params.name,
      sessionId: params.sessionId,
      userId: params.userId,
      tags: params.tags,
      input: maskPayload(params.input),
      metadata: maskPayload(params.metadata || {}),
    });

    const client = this.client;

    return {
      traceId,
      recordToolSpan({ toolUseId, toolName, input, output, isError, startTime, endTime }) {
        trace.span({
          name: `tool:${toolName}`,
          startTime: startTime || new Date(),
          endTime: endTime || new Date(),
          input: maskPayload(input),
          output: maskPayload(output),
          level: isError ? 'ERROR' : 'DEFAULT',
          metadata: { toolUseId, toolName, isError: Boolean(isError) },
        });
      },
      recordAssistantStep({ stepName, model, input, output, usage }) {
        trace.generation({
          name: stepName,
          model,
          input: input !== undefined ? maskPayload(input) : undefined,
          output: maskPayload(output),
          usage: usage
            ? {
                input: usage.input,
                output: usage.output,
                total: usage.total,
              }
            : undefined,
        });
      },
      async finish({ output, status, error, usage, costUsd, numTurns }) {
        trace.update({
          output: maskPayload(output),
          metadata: maskPayload({
            status,
            error,
            usage,
            costUsd,
            numTurns,
          }),
        });
        await client.flushAsync().catch((err: unknown) => {
          logJson('error', 'langfuse flushAsync failed', {
            traceId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      },
    };
  }

  async shutdown(): Promise<void> {
    if (!this.client) return;
    await this.client.shutdownAsync().catch((err: unknown) => {
      logJson('error', 'langfuse shutdownAsync failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
}
