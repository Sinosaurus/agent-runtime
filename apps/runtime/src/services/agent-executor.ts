import { randomUUID } from 'node:crypto';
import type { Options, PermissionResult, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { EventType } from '@ag-ui/core';
import { EventEncoder } from '@ag-ui/encoder';
import { buildSafeSubprocessEnv, config } from '../config.js';
import type { AgentRuntimeProfile, AgentsStore } from './agents-store.js';
import type { ConcurrencyManager } from './concurrency.js';
import type { InteractionHub } from './interaction-hub.js';
import type { SessionRecord, SessionStore } from './session-store.js';
import type { CapabilitiesStore } from './skills-store.js';
import type { TraceService } from './trace.service.js';

const DEFAULT_READONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS']);

export interface ExecuteAgentParams {
  session: SessionRecord;
  agentProfile?: AgentRuntimeProfile | null;
  prompt: string;
  runId?: string;
  mode: 'autonomous' | 'interactive';
  model?: string;
  userId?: string;
  tenantId?: string;
  systemPrompt?: string;
  allowedTools?: string[];
  autoApproveTools?: string[];
  skills?: 'all' | string[];
  mcpServers?: Record<string, unknown>;
  maxTurns?: number;
  timeoutMs?: number;
  requestSignal?: AbortSignal;
  enforceAgentBoundaries?: boolean;
}

export class AgentExecutor {
  constructor(
    private readonly sessionStore: SessionStore,
    private readonly interactionHub: InteractionHub,
    private readonly traceService: TraceService,
    private readonly concurrency: ConcurrencyManager,
    private readonly capabilities: CapabilitiesStore,
    private readonly agentsStore: AgentsStore,
  ) {}

  /**
   * 启动 Agent 执行并返回 AG-UI SSE ReadableStream 以及 traceId / runId（供响应头透传）
   */
  createAgUiStream(params: ExecuteAgentParams): {
    stream: ReadableStream<Uint8Array>;
    traceId: string;
    runId: string;
  } {
    const encoder = new EventEncoder();
    const textEncoder = new TextEncoder();
    const runId = params.runId || `run_${randomUUID().replace(/-/g, '')}`;
    const threadId = params.session.sessionId;
    const agentProfile = params.agentProfile ?? null;
    const effectiveAgentId = agentProfile?.id || params.session.agentId;
    const effectiveModel =
      params.model || params.session.model || agentProfile?.model || config.defaultModel;
    const effectiveUserId = params.userId || params.session.userId;
    const effectiveTenantId = params.tenantId || params.session.tenantId;

    const abortController = new AbortController();
    const timeoutMs = params.timeoutMs || config.defaultTimeoutMs;

    const trace = this.traceService.startTrace({
      name: effectiveAgentId ? `agent:${effectiveAgentId}:${params.mode}` : `agent-run:${params.mode}`,
      input: {
        prompt: params.prompt,
        mode: params.mode,
        model: effectiveModel,
        ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
      },
      sessionId: threadId,
      userId: effectiveUserId,
      tenantId: effectiveTenantId,
      agentId: effectiveAgentId,
      runId,
      mode: params.mode,
      model: effectiveModel,
      tags: [
        'agent-runtime-server',
        ...(effectiveAgentId ? [`agent:${effectiveAgentId}`] : []),
        params.mode,
        effectiveModel,
      ],
      metadata: {
        runId,
        ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
        ...(agentProfile?.mcpGroup ? { mcpGroup: agentProfile.mcpGroup } : {}),
        tenantId: effectiveTenantId,
        workspaceDir: params.session.workspaceDir,
      },
    });

    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        let closed = false;
        let outcome: 'completed' | 'failed' | 'aborted' = 'completed';

        const safeEnqueue = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(textEncoder.encode(chunk));
          } catch {
            closed = true;
          }
        };

        const emit = (event: Record<string, unknown>) => {
          safeEnqueue(
            encoder.encodeSSE({
              timestamp: Date.now(),
              ...event,
            } as never),
          );
        };

        // 心跳保活，防止 K8s Ingress / 内网 SLB 空闲断连
        const heartbeatTimer = setInterval(() => {
          safeEnqueue(': ping\n\n');
        }, config.sseHeartbeatMs);

        // 单次任务超时控制
        const timeoutTimer = setTimeout(() => {
          outcome = 'aborted';
          abortController.abort(new Error(`Agent run timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        // 客户端断连监听：立刻取消子进程释放算力
        const onClientAbort = () => {
          outcome = 'aborted';
          abortController.abort(new Error('Client disconnected'));
        };
        if (params.requestSignal) {
          if (params.requestSignal.aborted) {
            onClientAbort();
          } else {
            params.requestSignal.addEventListener('abort', onClientAbort, { once: true });
          }
        }

        const autoApproveSet = new Set<string>(
          params.autoApproveTools && params.autoApproveTools.length > 0
            ? params.autoApproveTools
            : Array.from(DEFAULT_READONLY_TOOLS),
        );

        let finalOutputText = '';
        let activeMessageId: string | null = null;
        let activeReasoningId: string | null = null;
        let activeToolCallId: string | null = null;
        let usageSummary: Record<string, unknown> | undefined;
        let costUsd: number | undefined;
        let numTurns: number | undefined;
        let llmTurnIndex = 0;
        let llmTurnStartMs = Date.now();

        const closeActiveText = () => {
          if (activeMessageId) {
            emit({ type: EventType.TEXT_MESSAGE_END, messageId: activeMessageId });
            activeMessageId = null;
          }
        };

        const closeActiveReasoning = () => {
          if (activeReasoningId) {
            emit({ type: EventType.REASONING_MESSAGE_END, messageId: activeReasoningId });
            emit({ type: EventType.REASONING_END, messageId: activeReasoningId });
            activeReasoningId = null;
          }
        };

        const closeActiveToolCall = () => {
          if (activeToolCallId) {
            emit({ type: EventType.TOOL_CALL_END, toolCallId: activeToolCallId });
            activeToolCallId = null;
          }
        };

        try {
          emit({
            type: EventType.RUN_STARTED,
            threadId,
            runId,
          });

          // 若绑定了智能体定义，则按智能体严格隔离：独立 AGENT.md、独立 Skill 白名单、独立 MCP Group（不合并全局 MCP）
          const resolvedAgent =
            agentProfile ??
            (params.session.agentId
              ? await this.agentsStore.getAgentRuntimeProfile(params.session.agentId)
              : null);

          const enforceBoundaries = Boolean(params.enforceAgentBoundaries);
          const defaultSysPrompt = resolvedAgent
            ? resolvedAgent.agentMd || undefined
            : (await this.capabilities.getSystemPrompt()).content || undefined;

          const baseMcpServers = resolvedAgent
            ? this.agentsStore.buildIsolatedMcpServers(resolvedAgent)
            : await this.capabilities.getMcpServers();

          const mergedMcpServers: Record<string, unknown> =
            enforceBoundaries && resolvedAgent
              ? { ...baseMcpServers }
              : {
                  ...baseMcpServers,
                  ...params.session.mcpServers,
                  ...params.mcpServers,
                };
          const combinedSystemPrompt =
            enforceBoundaries && resolvedAgent
              ? defaultSysPrompt
              : params.systemPrompt || params.session.systemPrompt || defaultSysPrompt;
          const effectiveSkills =
            enforceBoundaries && resolvedAgent
              ? resolvedAgent.skills
              : params.skills ?? params.session.skills ?? (resolvedAgent ? resolvedAgent.skills : 'all');
          const effectiveAllowedTools =
            enforceBoundaries && resolvedAgent
              ? resolvedAgent.allowedTools
              : params.allowedTools || params.session.allowedTools || resolvedAgent?.allowedTools;
          const effectiveMaxTurns =
            enforceBoundaries && resolvedAgent
              ? resolvedAgent.maxTurns || config.defaultMaxTurns
              : params.maxTurns || resolvedAgent?.maxTurns || config.defaultMaxTurns;
          const effectiveMode =
            enforceBoundaries && resolvedAgent ? resolvedAgent.mode : params.mode;

          if (
            (enforceBoundaries && resolvedAgent?.autoApproveTools?.length) ||
            (!params.autoApproveTools && resolvedAgent?.autoApproveTools?.length)
          ) {
            autoApproveSet.clear();
            for (const toolName of resolvedAgent.autoApproveTools) {
              autoApproveSet.add(toolName);
            }
          } else if (enforceBoundaries && resolvedAgent) {
            autoApproveSet.clear();
            for (const toolName of DEFAULT_READONLY_TOOLS) {
              autoApproveSet.add(toolName);
            }
          }

          const sdkOptions: Options = {
            cwd: params.session.workspaceDir,
            model: effectiveModel,
            maxTurns: effectiveMaxTurns,
            abortController,
            includePartialMessages: true,
            // 仅从受控的 user 目录 ($CLAUDE_CONFIG_DIR/skills) 加载技能，避免工作区不可信配置注入
            settingSources: ['user'],
            skills: effectiveSkills,
            strictMcpConfig: config.strictMcpConfig,
            env: buildSafeSubprocessEnv({
              model: effectiveModel,
              anthropicAuthToken: resolvedAgent?.bifrostApiKey,
              traceId: trace.traceId,
              sessionId: threadId,
              userId: effectiveUserId,
            }),
            ...(params.session.claudeSessionId ? { resume: params.session.claudeSessionId } : {}),
            ...(combinedSystemPrompt ? { systemPrompt: combinedSystemPrompt } : {}),
            ...(effectiveAllowedTools ? { allowedTools: effectiveAllowedTools } : {}),
            ...(Object.keys(mergedMcpServers).length > 0
              ? { mcpServers: mergedMcpServers as Options['mcpServers'] }
              : {}),
          };

          if (effectiveMode === 'autonomous') {
            sdkOptions.permissionMode = 'bypassPermissions';
            sdkOptions.allowDangerouslySkipPermissions = true;
          } else {
            sdkOptions.permissionMode = 'default';
            sdkOptions.canUseTool = async (
              toolName: string,
              toolInput: Record<string, unknown>,
              hookOptions,
            ): Promise<PermissionResult> => {
              const isClarification = toolName === 'AskUserQuestion';
              if (!isClarification && autoApproveSet.has(toolName)) {
                return { behavior: 'allow', updatedInput: toolInput };
              }

              const interactionId = `int_${randomUUID().replace(/-/g, '')}`;
              this.concurrency.incInteractions();
              const hitlSpan = trace.startChildSpan({
                name: isClarification ? 'HITL Clarification' : `HITL Approval: ${toolName}`,
                type: 'EVENT',
                input: { interactionId, toolName, toolInput, blockedPath: hookOptions.blockedPath },
                metadata: { interactionType: isClarification ? 'clarification' : 'tool_approval' },
              });

              // 通过 AG-UI CUSTOM 事件通知前端弹出审批/澄清 UI
              emit({
                type: EventType.CUSTOM,
                name: 'interaction.required',
                value: {
                  interactionId,
                  sessionId: threadId,
                  runId,
                  interactionType: isClarification ? 'clarification' : 'tool_approval',
                  toolName,
                  toolInput,
                  blockedPath: hookOptions.blockedPath,
                  timeoutMs: config.interactionTimeoutMs,
                  callbackUrl: `/agent-runtime-server/v1/sessions/${threadId}/interactions/${interactionId}`,
                },
              });

              try {
                const decision = await this.interactionHub.waitForDecision(
                  interactionId,
                  threadId,
                  config.interactionTimeoutMs,
                  hookOptions.signal,
                );

                emit({
                  type: EventType.CUSTOM,
                  name: 'interaction.resolved',
                  value: {
                    interactionId,
                    sessionId: threadId,
                    decision: decision.decision,
                  },
                });

                hitlSpan.end({
                  output: {
                    decision: decision.decision,
                    message: decision.message,
                    answers: decision.answers,
                  },
                  status: decision.decision === 'allow' ? 'OK' : 'ERROR',
                  level: decision.decision === 'allow' ? 'DEFAULT' : 'WARNING',
                  error: decision.decision === 'deny' ? (decision.message || 'User denied') : undefined,
                });

                if (decision.decision === 'allow') {
                  const updatedInput = decision.answers
                    ? { ...toolInput, answers: decision.answers }
                    : decision.updatedInput || toolInput;
                  return {
                    behavior: 'allow',
                    updatedInput,
                  };
                }

                return {
                  behavior: 'deny',
                  message: decision.message || 'User denied tool execution',
                };
              } catch (err) {
                hitlSpan.end({
                  status: 'ERROR',
                  level: 'ERROR',
                  error: err instanceof Error ? err.message : String(err),
                });
                throw err;
              } finally {
                this.concurrency.decInteractions();
              }
            };
          }

          await trace.runWithContext(async () => {
            const queryStream = this.traceService.query({
              prompt: params.prompt,
              options: sdkOptions,
            });

            for await (const msg of queryStream as AsyncIterable<SDKMessage>) {
              // 1. 捕获 Claude Code 原生 session_id 用于后续多轮 resume
              if ('session_id' in msg && typeof msg.session_id === 'string' && msg.session_id) {
                if (params.session.claudeSessionId !== msg.session_id) {
                  params.session.claudeSessionId = msg.session_id;
                  await this.sessionStore.save(params.session);
                }
              }

              // 2. 流式增量事件 (Anthropic stream_event)
              if (msg.type === 'stream_event') {
                const ev = (msg as unknown as { event?: Record<string, unknown> }).event;
                if (!ev) continue;

                if (ev.type === 'message_start') {
                  llmTurnStartMs = Date.now();
                } else if (ev.type === 'content_block_start') {
                  const block = ev.content_block as Record<string, unknown> | undefined;
                  if (!block) continue;

                  if (block.type === 'text') {
                    closeActiveReasoning();
                    closeActiveToolCall();
                    activeMessageId = `msg_${randomUUID().replace(/-/g, '')}`;
                    emit({
                      type: EventType.TEXT_MESSAGE_START,
                      messageId: activeMessageId,
                      role: 'assistant',
                    });
                  } else if (block.type === 'thinking') {
                    closeActiveText();
                    closeActiveToolCall();
                    activeReasoningId = `rsn_${randomUUID().replace(/-/g, '')}`;
                    emit({ type: EventType.REASONING_START, messageId: activeReasoningId });
                    emit({
                      type: EventType.REASONING_MESSAGE_START,
                      messageId: activeReasoningId,
                      role: 'reasoning',
                    });
                  } else if (block.type === 'tool_use') {
                    closeActiveText();
                    closeActiveReasoning();
                    activeToolCallId = String(block.id || `tc_${randomUUID().replace(/-/g, '')}`);
                    emit({
                      type: EventType.TOOL_CALL_START,
                      toolCallId: activeToolCallId,
                      toolCallName: String(block.name || 'unknown'),
                    });
                  }
                } else if (ev.type === 'content_block_delta') {
                  const delta = ev.delta as Record<string, unknown> | undefined;
                  if (!delta) continue;

                  if (delta.type === 'text_delta' && typeof delta.text === 'string') {
                    if (!activeMessageId) {
                      activeMessageId = `msg_${randomUUID().replace(/-/g, '')}`;
                      emit({
                        type: EventType.TEXT_MESSAGE_START,
                        messageId: activeMessageId,
                        role: 'assistant',
                      });
                    }
                    finalOutputText += delta.text;
                    emit({
                      type: EventType.TEXT_MESSAGE_CONTENT,
                      messageId: activeMessageId,
                      delta: delta.text,
                    });
                  } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
                    if (!activeReasoningId) {
                      activeReasoningId = `rsn_${randomUUID().replace(/-/g, '')}`;
                      emit({ type: EventType.REASONING_START, messageId: activeReasoningId });
                      emit({
                        type: EventType.REASONING_MESSAGE_START,
                        messageId: activeReasoningId,
                        role: 'reasoning',
                      });
                    }
                    emit({
                      type: EventType.REASONING_MESSAGE_CONTENT,
                      messageId: activeReasoningId,
                      delta: delta.thinking,
                    });
                  } else if (
                    delta.type === 'input_json_delta' &&
                    typeof delta.partial_json === 'string' &&
                    activeToolCallId
                  ) {
                    emit({
                      type: EventType.TOOL_CALL_ARGS,
                      toolCallId: activeToolCallId,
                      delta: delta.partial_json,
                    });
                  }
                } else if (ev.type === 'content_block_stop') {
                  closeActiveText();
                  closeActiveReasoning();
                  closeActiveToolCall();
                }
                continue;
              }

              // 3. 记录每一轮 LLM 生成（GENERATION Observation），用于还原完整的模型思考/工具计划链路
              if (msg.type === 'assistant') {
                llmTurnIndex += 1;
                const nowMs = Date.now();
                const assistantMsg = (
                  msg as unknown as {
                    message?: {
                      id?: string;
                      model?: string;
                      stop_reason?: string;
                      usage?: Record<string, unknown>;
                      content?: unknown[];
                    };
                  }
                ).message;
                const blocks = Array.isArray(assistantMsg?.content) ? assistantMsg.content : [];
                trace.recordGeneration({
                  name: `LLM Generation #${llmTurnIndex}`,
                  model: assistantMsg?.model || effectiveModel,
                  input: llmTurnIndex === 1 ? { prompt: params.prompt } : undefined,
                  output: blocks.length > 0 ? blocks : undefined,
                  startTimeMs: llmTurnStartMs,
                  endTimeMs: nowMs,
                  usage: assistantMsg?.usage,
                  metadata: {
                    turn: llmTurnIndex,
                    messageId: assistantMsg?.id,
                    stopReason: assistantMsg?.stop_reason,
                  },
                });
                llmTurnStartMs = nowMs;
                continue;
              }

              // 4. user 消息里的 tool_result：推 AG-UI TOOL_CALL_RESULT（TOOL Span 由 OpenInference 自动采集）
              if (msg.type === 'user') {
                llmTurnStartMs = Date.now();
                const messageObj = (msg as { message?: { content?: unknown[] } }).message;
                const contentBlocks = Array.isArray(messageObj?.content) ? messageObj.content : [];
                for (const rawBlock of contentBlocks) {
                  const block = rawBlock as Record<string, unknown>;
                  if (block.type === 'tool_result') {
                    const toolUseId = String(block.tool_use_id || '');
                    const contentStr =
                      typeof block.content === 'string'
                        ? block.content
                        : JSON.stringify(block.content ?? '');

                    emit({
                      type: EventType.TOOL_CALL_RESULT,
                      messageId: `res_${randomUUID().replace(/-/g, '')}`,
                      toolCallId: toolUseId,
                      content: contentStr,
                      role: 'tool',
                    });
                  }
                }
                continue;
              }

              // 5. 最终结果消息
              if (msg.type === 'result') {
                const res = msg as unknown as Record<string, unknown>;
                if (typeof res.result === 'string' && res.result.length > 0) {
                  if (!finalOutputText) {
                    // 若底层未发 partial text，兜底补发一条完整文本
                    const fallbackMsgId = `msg_${randomUUID().replace(/-/g, '')}`;
                    emit({
                      type: EventType.TEXT_MESSAGE_START,
                      messageId: fallbackMsgId,
                      role: 'assistant',
                    });
                    emit({
                      type: EventType.TEXT_MESSAGE_CONTENT,
                      messageId: fallbackMsgId,
                      delta: res.result,
                    });
                    emit({
                      type: EventType.TEXT_MESSAGE_END,
                      messageId: fallbackMsgId,
                    });
                  }
                  finalOutputText = res.result;
                }
                usageSummary = res.usage as Record<string, unknown> | undefined;
                costUsd = typeof res.total_cost_usd === 'number' ? res.total_cost_usd : undefined;
                numTurns = typeof res.num_turns === 'number' ? res.num_turns : undefined;
                if (res.is_error) {
                  outcome = 'failed';
                }
              }
            }
          });

          closeActiveText();
          closeActiveReasoning();
          closeActiveToolCall();

          emit({
            type: EventType.RUN_FINISHED,
            threadId,
            runId,
            result: {
              sessionId: threadId,
              claudeSessionId: params.session.claudeSessionId,
              traceId: trace.traceId,
              numTurns,
              costUsd,
              usage: usageSummary,
            },
          });

          await trace.finish({
            output: {
              text: finalOutputText,
              claudeSessionId: params.session.claudeSessionId,
            },
            status: outcome,
            usage: usageSummary,
            costUsd,
            numTurns,
          });
        } catch (err) {
          closeActiveText();
          closeActiveReasoning();
          closeActiveToolCall();

          const errMessage = err instanceof Error ? err.message : String(err);
          const isAborted = abortController.signal.aborted;
          outcome = isAborted ? 'aborted' : 'failed';
          emit({
            type: EventType.RUN_ERROR,
            message: errMessage,
            code: isAborted ? 'RUN_ABORTED' : 'RUN_FAILED',
          });

          await trace.finish({
            output: { text: finalOutputText },
            status: outcome,
            error: errMessage,
          });
        } finally {
          clearInterval(heartbeatTimer);
          clearTimeout(timeoutTimer);
          if (params.requestSignal) {
            params.requestSignal.removeEventListener('abort', onClientAbort);
          }
          this.concurrency.release(outcome);
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // ignore already closed
            }
          }
        }
      },
      cancel: () => {
        abortController.abort(new Error('SSE stream cancelled by consumer'));
      },
    });

    return {
      stream,
      traceId: trace.traceId,
      runId,
    };
  }
}
