import { z } from '@hono/zod-openapi';

export const ModeEnum = z.enum(['autonomous', 'interactive']).openapi({
  description:
    'autonomous: 全自动推进无需人工审批（适合后端服务调用）; interactive: 支持通过 SSE 发起工具审批与澄清（适合前端多轮交互）',
  example: 'autonomous',
});

export const AutonomousRunRequestSchema = z
  .object({
    agentId: z.string().optional().openapi({
      description: '可选：指定预配置的智能体 ID（自动加载对应 AGENT.md、Skill 白名单、MCP Group 与模型）',
      example: 'ops-agent',
    }),
    prompt: z.string().min(1).openapi({
      description: '发送给 Agent 的任务指令',
      example: '分析当前目录下的项目结构并输出总结',
    }),
    model: z.string().optional().openapi({
      description: '可选模型别名（对应 LiteLLM 中配置的 OpenAI 或 Anthropic 私有模型）',
      example: 'qwen3-coder',
    }),
    sessionId: z.string().optional().openapi({
      description: '可选会话 ID；传入已有 sessionId 可复用上下文',
    }),
    userId: z.string().optional().openapi({
      description: '调用方用户标识（用于链路审计与追踪）',
    }),
    tenantId: z.string().optional().openapi({
      description: '租户/业务线标识',
    }),
    systemPrompt: z.string().optional().openapi({
      description: '可选覆盖或追加的系统提示词',
    }),
    allowedTools: z.array(z.string()).optional().openapi({
      description: '允许 Agent 使用的工具白名单（如 Read, Grep, Glob, Bash）',
      example: ['Read', 'Grep', 'Glob'],
    }),
    skills: z.union([z.literal('all'), z.array(z.string())]).optional().openapi({
      description: '本轮启用的 Skill 列表，默认 "all" 启用所有已安装技能，传 [] 禁用技能',
      example: 'all',
    }),
    mcpServers: z.record(z.string(), z.unknown()).optional().openapi({
      description: '可选：本轮额外追加或覆盖的 MCP Server 配置（如动态内网 HTTP/SSE MCP）',
    }),
    maxTurns: z.number().int().min(1).max(100).optional().openapi({
      description: '最大执行轮数，防止死循环',
      example: 15,
    }),
    timeoutMs: z.number().int().min(5000).max(3_600_000).optional().openapi({
      description: '单次执行超时时间（毫秒）',
      example: 300000,
    }),
  })
  .openapi('AutonomousRunRequest');

export const CreateSessionRequestSchema = z
  .object({
    sessionId: z.string().optional().openapi({
      description: '可选自定义会话 ID，不传则自动生成',
    }),
    agentId: z.string().optional().openapi({
      description: '可选：绑定指定智能体 ID（严格隔离 AGENT.md、Skill 白名单与 MCP Group）',
      example: 'ops-agent',
    }),
    mode: ModeEnum.optional(),
    model: z.string().optional().openapi({
      description: '会话默认模型别名',
      example: 'claude-internal',
    }),
    userId: z.string().optional(),
    tenantId: z.string().optional(),
    systemPrompt: z.string().optional(),
    allowedTools: z.array(z.string()).optional(),
    skills: z.union([z.literal('all'), z.array(z.string())]).optional(),
    mcpServers: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('CreateSessionRequest');

export const SessionResponseSchema = z
  .object({
    sessionId: z.string(),
    agentId: z.string().optional(),
    claudeSessionId: z.string().optional(),
    mode: ModeEnum,
    model: z.string().optional(),
    userId: z.string().optional(),
    tenantId: z.string().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('SessionResponse');

export const SendSessionMessageRequestSchema = z
  .object({
    prompt: z.string().min(1).openapi({
      description: '本轮用户输入消息',
      example: '帮我检查 k8s yaml 配置是否有安全风险',
    }),
    model: z.string().optional().openapi({
      description: '可选：仅本轮覆盖模型别名',
    }),
    maxTurns: z.number().int().min(1).max(100).optional(),
    timeoutMs: z.number().int().min(5000).max(3_600_000).optional(),
    autoApproveTools: z.array(z.string()).optional().openapi({
      description: '交互模式下免审批的只读工具白名单（默认 Read, Glob, Grep 自动放行）',
      example: ['Read', 'Glob', 'Grep'],
    }),
    skills: z.union([z.literal('all'), z.array(z.string())]).optional(),
    mcpServers: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi('SendSessionMessageRequest');

export const SubmitInteractionRequestSchema = z
  .object({
    decision: z.enum(['allow', 'deny']).openapi({
      description: 'allow: 允许执行或提交澄清回答; deny: 拒绝执行',
      example: 'allow',
    }),
    message: z.string().optional().openapi({
      description: '拒绝原因或补充说明',
    }),
    updatedInput: z.record(z.string(), z.unknown()).optional().openapi({
      description: '可选：修改后的工具入参（例如修改命令或补充澄清答案）',
    }),
    answers: z.record(z.string(), z.string()).optional().openapi({
      description: '当交互类型为 clarification (AskUserQuestion) 时的问答键值映射',
    }),
  })
  .openapi('SubmitInteractionRequest');

export const SubmitInteractionResponseSchema = z
  .object({
    ok: z.boolean(),
    interactionId: z.string(),
    sessionId: z.string(),
    reason: z.string().optional(),
  })
  .openapi('SubmitInteractionResponse');

export const AgUiRunRequestSchema = z
  .object({
    threadId: z.string().min(1).openapi({
      description: 'AG-UI threadId（映射为 Agent sessionId）',
      example: 'thread_001',
    }),
    runId: z.string().optional().openapi({
      description: 'AG-UI runId，不传则自动生成',
    }),
    messages: z
      .array(
        z.object({
          id: z.string().optional(),
          role: z.string(),
          content: z.unknown(),
        }),
      )
      .min(1)
      .openapi({
        description: 'AG-UI 标准消息列表，默认取最后一条 user 消息作为本轮输入',
      }),
    forwardedProps: z
      .object({
        agentId: z.string().optional(),
        mode: ModeEnum.optional(),
        model: z.string().optional(),
        userId: z.string().optional(),
        tenantId: z.string().optional(),
        maxTurns: z.number().int().optional(),
        allowedTools: z.array(z.string()).optional(),
        autoApproveTools: z.array(z.string()).optional(),
        skills: z.union([z.literal('all'), z.array(z.string())]).optional(),
        mcpServers: z.record(z.string(), z.unknown()).optional(),
      })
      .optional()
      .openapi({
        description: '透传给 Agent Runtime 的扩展参数',
      }),
  })
  .openapi('AgUiRunRequest');

export const ErrorResponseSchema = z
  .object({
    error: z.string(),
    code: z.string().optional(),
  })
  .openapi('ErrorResponse');

export const SkillFileEntrySchema = z
  .object({
    path: z.string(),
    sizeBytes: z.number().int(),
    isText: z.boolean(),
  })
  .openapi('SkillFileEntry');

export const SkillFileDetailSchema = SkillFileEntrySchema.extend({
  content: z.string(),
}).openapi('SkillFileDetail');

export const SkillSummarySchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    updatedAt: z.string(),
    sizeBytes: z.number().int(),
    fileCount: z.number().int(),
  })
  .openapi('SkillSummary');

export const SkillDetailSchema = SkillSummarySchema.extend({
  content: z.string().openapi({ description: 'SKILL.md Markdown 正文（支持 YAML Frontmatter）' }),
  files: z.array(SkillFileEntrySchema).openapi({ description: 'Skill 包内的全部文件清单' }),
}).openapi('SkillDetail');

export const UpsertSkillRequestSchema = z
  .object({
    content: z.string().min(1).openapi({
      description: 'SKILL.md 完整内容，提交后立刻热生效，无需重启 Pod',
      example: '---\nname: k8s-audit\ndescription: 检查 K8s 清单安全合规项\n---\n\n请按企业安全基线逐项审查 YAML。',
    }),
  })
  .openapi('UpsertSkillRequest');

export const UpsertSkillFileRequestSchema = z
  .object({
    path: z.string().min(1).openapi({
      description: '相对路径（如 references/guide.md 或 scripts/check.sh）',
    }),
    content: z.string().openapi({
      description: '文本文件完整内容',
    }),
  })
  .openapi('UpsertSkillFileRequest');

export const ImportSkillResponseSchema = z
  .object({
    skill: SkillDetailSchema,
    importedFiles: z.number().int(),
    overwritten: z.boolean(),
  })
  .openapi('ImportSkillResponse');

export const SystemPromptSchema = z
  .object({
    content: z.string(),
    source: z.enum(['pvc-override', 'configmap', 'none']).optional(),
  })
  .openapi('SystemPrompt');

export const AgentSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    model: z.string().optional(),
    mode: ModeEnum,
    skills: z.array(z.string()),
    mcpGroup: z.string().optional(),
    allowedTools: z.array(z.string()).optional(),
    updatedAt: z.string(),
  })
  .openapi('AgentSummary');

export const AgentDetailSchema = AgentSummarySchema.extend({
  agentMd: z.string().openapi({ description: 'AGENT.md 专属指令与人设定义' }),
  autoApproveTools: z.array(z.string()).optional(),
  maxTurns: z.number().int().optional(),
  hasMcpToken: z.boolean(),
  hasBifrostApiKey: z.boolean(),
}).openapi('AgentDetail');

export const UpsertAgentRequestSchema = z
  .object({
    name: z.string().min(1).openapi({ description: '智能体展示名称', example: '运维排障助手' }),
    description: z.string().optional(),
    agentMd: z.string().default('').openapi({
      description: 'AGENT.md 完整内容（作为该智能体隔离的 systemPrompt）',
    }),
    model: z.string().optional(),
    mode: ModeEnum.default('interactive'),
    skills: z.array(z.string()).default([]).openapi({
      description: '该智能体允许加载的 Skill 名称白名单（空数组表示不加载任何 Skill）',
    }),
    mcpGroup: z.string().optional().openapi({
      description: 'MCPHub 中为该智能体分配的专属 Group 名称（映射到 /mcp-hub/mcp/<mcpGroup>）',
      example: 'ops',
    }),
    mcpToken: z.string().optional().openapi({
      description: '可选：该 MCP Group 的专属 Bearer Token（不传则保留原值，传空字符串清空）',
    }),
    allowedTools: z.array(z.string()).optional(),
    autoApproveTools: z.array(z.string()).optional(),
    maxTurns: z.number().int().min(1).max(100).optional(),
    bifrostApiKey: z.string().optional().openapi({
      description: '可选：该智能体专属的 Bifrost Virtual Key，用于独立限流与预算隔离',
    }),
  })
  .openapi('UpsertAgentRequest');

export const CapabilitiesResponseSchema = z
  .object({
    version: z.string(),
    defaultModel: z.string(),
    gatewayBaseUrl: z.string(),
    strictMcpConfig: z.boolean(),
    agents: z.array(AgentSummarySchema),
    skills: z.array(SkillSummarySchema),
    mcpServers: z.array(z.string()),
    systemPromptSource: z.enum(['pvc-override', 'configmap', 'none']),
  })
  .openapi('CapabilitiesResponse');
