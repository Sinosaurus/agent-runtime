<template>
  <div class="chat-workspace">
    <!-- Left: Agent Rail -->
    <aside class="agent-rail">
      <div class="rail-top">
        <div class="rail-title-row">
          <span class="rail-title">隔离智能体</span>
          <span class="count-pill">{{ agents.length }}</span>
          <el-tooltip content="刷新列表" placement="top">
            <button type="button" class="icon-btn" @click="loadAgents">
              <el-icon><Refresh /></el-icon>
            </button>
          </el-tooltip>
        </div>
        <el-input
          v-model="agentSearch"
          size="small"
          placeholder="搜索智能体名称或 ID..."
          clearable
          class="rail-search"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
      </div>

      <el-scrollbar class="rail-list">
        <div
          v-for="agent in filteredAgents"
          :key="agent.id"
          class="agent-card"
          :class="{ active: selectedAgentId === agent.id }"
          @click="selectAgent(agent.id)"
        >
          <div class="agent-avatar">
            {{ (agent.name || agent.id).slice(0, 1).toUpperCase() }}
          </div>
          <div class="agent-info">
            <div class="agent-name-row">
              <span class="agent-name">{{ agent.name }}</span>
              <span v-if="agent.mcpGroup" class="mini-badge">{{ agent.mcpGroup }}</span>
            </div>
            <div class="agent-id">{{ agent.id }}</div>
            <div v-if="agent.description" class="agent-desc">{{ agent.description }}</div>
          </div>
        </div>

        <div v-if="filteredAgents.length === 0" class="rail-empty">
          <el-empty
            :description="agents.length === 0 ? '暂无已配置智能体' : '未匹配到智能体'"
            :image-size="52"
          />
        </div>
      </el-scrollbar>
    </aside>

    <!-- Right: Chat Stage -->
    <section class="chat-stage">
      <header class="stage-header">
        <div class="stage-agent">
          <div class="stage-avatar">
            {{ (currentAgent?.name || 'A').slice(0, 1).toUpperCase() }}
          </div>
          <div>
            <div class="stage-name-row">
              <span class="stage-name">{{ currentAgent?.name || '默认智能体' }}</span>
              <span class="mini-badge">{{ currentAgent?.mode || 'interactive' }}</span>
              <span v-if="currentAgent?.mcpGroup" class="mini-badge">
                MCP: {{ currentAgent.mcpGroup }}
              </span>
              <span v-if="currentAgent?.model" class="mini-badge mono">
                {{ currentAgent.model }}
              </span>
            </div>
            <div class="stage-sub">
              <span>Session</span>
              <code>{{ sessionId.slice(0, 16) }}</code>
              <span v-if="currentAgent?.skills?.length">
                · {{ currentAgent.skills.length }} 项技能已挂载
              </span>
            </div>
          </div>
        </div>

        <div class="stage-actions">
          <el-button size="small" @click="resetSession">
            <el-icon style="margin-right: 4px"><Plus /></el-icon>
            新建会话
          </el-button>
        </div>
      </header>

      <div ref="msgContainerRef" class="msg-viewport">
        <!-- Empty Welcome State -->
        <div v-if="messages.length === 0" class="empty-hero">
          <div class="hero-icon">
            <el-icon :size="22"><ChatDotRound /></el-icon>
          </div>
          <h2>向「{{ currentAgent?.name || '智能体' }}」发起任务</h2>
          <p>
            {{
              currentAgent?.description ||
              '支持 AG-UI 实时流式输出、隔离 MCP 工具调用与高危操作人工审批（HITL）。'
            }}
          </p>
          <div class="starter-grid">
            <button
              v-for="item in starterPrompts"
              :key="item.title"
              type="button"
              class="starter-card"
              @click="useStarter(item.prompt)"
            >
              <div class="starter-title">{{ item.title }}</div>
              <div class="starter-desc">{{ item.desc }}</div>
            </button>
          </div>
        </div>

        <!-- Messages -->
        <div v-else class="msg-thread">
          <div v-for="msg in messages" :key="msg.id" class="msg-row" :class="msg.role">
            <div v-if="msg.role === 'assistant'" class="msg-avatar ai">AI</div>
            <div class="msg-bubble" :class="msg.role">
              <div v-if="msg.toolCalls.length" class="tool-strip">
                <div
                  v-for="(tc, idx) in msg.toolCalls"
                  :key="idx"
                  class="tool-chip"
                  :class="tc.done ? 'done' : 'running'"
                >
                  <span class="tool-dot" />
                  <span class="tool-name">{{ tc.name }}</span>
                  <span class="tool-state">{{ tc.done ? '完成' : '执行中' }}</span>
                </div>
              </div>

              <div
                v-if="msg.content"
                class="markdown-body"
                v-html="renderMarkdown(msg.content)"
              />
              <div v-else-if="streaming && msg.role === 'assistant'" class="typing-dots">
                <span /><span /><span />
              </div>
            </div>
          </div>

          <!-- HITL Approval Card -->
          <div v-if="pendingInteraction" class="hitl-card">
            <div class="hitl-head">
              <span class="hitl-badge">人工审批确认 (HITL)</span>
              <span class="hitl-tool">{{ pendingInteraction.toolName || '敏感操作' }}</span>
            </div>
            <pre class="hitl-pre">{{ JSON.stringify(pendingInteraction.input, null, 2) }}</pre>
            <div class="hitl-actions">
              <el-button type="primary" size="small" @click="respondInteraction('allow')">
                批准执行
              </el-button>
              <el-button type="danger" size="small" plain @click="respondInteraction('deny')">
                拒绝操作
              </el-button>
            </div>
          </div>
        </div>
      </div>

      <!-- Composer Dock -->
      <footer class="composer-wrap">
        <div class="composer-dock" :class="{ focused: composerFocused }">
          <el-input
            v-model="prompt"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 6 }"
            resize="none"
            placeholder="输入你的问题或执行指令..."
            class="composer-input"
            @focus="composerFocused = true"
            @blur="composerFocused = false"
            @keydown.meta.enter.prevent="sendMessage"
            @keydown.ctrl.enter.prevent="sendMessage"
          />
          <div class="composer-bar">
            <span class="shortcut-hint">按 <kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>Enter</kbd> 发送</span>
            <div class="composer-btns">
              <el-button v-if="streaming" type="danger" size="small" plain @click="stopStream">
                停止生成
              </el-button>
              <el-button
                type="primary"
                size="small"
                :loading="streaming"
                :disabled="!prompt.trim() && !streaming"
                @click="sendMessage"
              >
                发送指令
              </el-button>
            </div>
          </div>
        </div>
      </footer>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ChatDotRound, Plus, Refresh, Search } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { apiRequest, streamAgUiChat } from '@/api/http';
import { renderSafeMarkdown } from '@/utils/markdown';

interface AgentSummary {
  id: string;
  name: string;
  description?: string;
  model?: string;
  mode: string;
  mcpGroup?: string;
  skills: string[];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls: { id?: string; name: string; done: boolean }[];
}

interface PendingInteraction {
  interactionId: string;
  toolName?: string;
  input?: unknown;
}

const starterPrompts = [
  {
    title: '检查当前能力边界',
    desc: '列出当前智能体已挂载的 Skill 白名单与 MCP 工具组',
    prompt: '请简要说明你的角色定位、当前可用的工具与 Skill 能力。',
  },
  {
    title: '排查服务日志与配置',
    desc: '让智能体结合工作区文件快速定位异常原因',
    prompt: '请帮我梳理排查 K8s Pod 启动失败与 401 鉴权异常的标准检查步骤。',
  },
  {
    title: '生成结构化技术方案',
    desc: '输出带架构说明与验收清单的 Markdown 文档',
    prompt: '请帮我起草一份内网服务接入 Keycloak OIDC 与 LDAP 组权限映射的核对清单。',
  },
];

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `sess_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `sess_${hex}`;
}

const route = useRoute();
const agents = ref<AgentSummary[]>([]);
const agentSearch = ref('');
const selectedAgentId = ref<string>('');
const sessionId = ref<string>(generateSessionId());
const messages = ref<ChatMessage[]>([]);
const prompt = ref('');
const streaming = ref(false);
const composerFocused = ref(false);
const pendingInteraction = ref<PendingInteraction | null>(null);
const msgContainerRef = ref<HTMLElement | null>(null);
let abortController: AbortController | null = null;

const currentAgent = computed(() => agents.value.find((a) => a.id === selectedAgentId.value));
const filteredAgents = computed(() => {
  const q = agentSearch.value.trim().toLowerCase();
  if (!q) return agents.value;
  return agents.value.filter(
    (a) =>
      a.name.toLowerCase().includes(q) ||
      a.id.toLowerCase().includes(q) ||
      (a.mcpGroup || '').toLowerCase().includes(q),
  );
});

function renderMarkdown(text: string): string {
  return renderSafeMarkdown(text);
}

function scrollToBottom() {
  void nextTick(() => {
    const el = msgContainerRef.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

watch(
  () => [messages.value.length, messages.value[messages.value.length - 1]?.content, pendingInteraction.value],
  scrollToBottom,
);

async function loadAgents() {
  try {
    const res = await apiRequest<{ agents: AgentSummary[] }>('/api/platform/agents');
    agents.value = res.agents ?? [];
    const queryAgent = typeof route.query.agent === 'string' ? route.query.agent : '';
    if (queryAgent && agents.value.some((a) => a.id === queryAgent)) {
      selectedAgentId.value = queryAgent;
    } else if (!selectedAgentId.value && agents.value.length > 0) {
      selectedAgentId.value = agents.value[0].id;
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载智能体列表失败');
  }
}

function selectAgent(agentId: string) {
  if (selectedAgentId.value === agentId) return;
  selectedAgentId.value = agentId;
  resetSession();
}

function resetSession() {
  stopStream();
  sessionId.value = generateSessionId();
  messages.value = [];
  pendingInteraction.value = null;
}

function stopStream() {
  abortController?.abort();
  abortController = null;
  streaming.value = false;
}

function useStarter(text: string) {
  prompt.value = text;
  void sendMessage();
}

async function sendMessage() {
  const text = prompt.value.trim();
  if (!text || streaming.value) return;

  prompt.value = '';
  messages.value.push({
    id: `u_${Date.now()}`,
    role: 'user',
    content: text,
    toolCalls: [],
  });

  const assistantMsg: ChatMessage = {
    id: `a_${Date.now()}`,
    role: 'assistant',
    content: '',
    toolCalls: [],
  };
  messages.value.push(assistantMsg);

  streaming.value = true;
  pendingInteraction.value = null;
  abortController = new AbortController();

  try {
    await streamAgUiChat(
      {
        threadId: sessionId.value,
        messages: [{ role: 'user', content: text }],
        forwardedProps: {
          agentId: selectedAgentId.value || undefined,
          mode: currentAgent.value?.mode || 'interactive',
        },
      },
      (event) => {
        if (event.type === 'TEXT_MESSAGE_CONTENT' && typeof event.delta === 'string') {
          assistantMsg.content += event.delta;
        } else if (event.type === 'TOOL_CALL_START') {
          assistantMsg.toolCalls.push({
            id: typeof event.toolCallId === 'string' ? event.toolCallId : undefined,
            name: String(event.toolCallName ?? 'tool'),
            done: false,
          });
        } else if (event.type === 'TOOL_CALL_END') {
          const target =
            assistantMsg.toolCalls.find((t) => t.id && t.id === event.toolCallId) ??
            assistantMsg.toolCalls[assistantMsg.toolCalls.length - 1];
          if (target) target.done = true;
        } else if (
          event.type === 'CUSTOM' &&
          (event.name === 'interaction.required' || event.name === 'interaction_required')
        ) {
          const val = (event.value ?? {}) as Record<string, unknown>;
          pendingInteraction.value = {
            interactionId: String(val.interactionId ?? ''),
            toolName: typeof val.toolName === 'string' ? val.toolName : undefined,
            input: val.toolInput ?? val.input,
          };
        } else if (event.type === 'RUN_ERROR') {
          assistantMsg.content += `\n\n> 执行异常：${String(event.message ?? '未知错误')}`;
        }
      },
      abortController.signal,
    );
  } catch (err) {
    if ((err as Error).name !== 'AbortError') {
      ElMessage.error(err instanceof Error ? err.message : '对话请求失败');
    }
  } finally {
    streaming.value = false;
    abortController = null;
  }
}

async function respondInteraction(decision: 'allow' | 'deny') {
  if (!pendingInteraction.value) return;
  const { interactionId } = pendingInteraction.value;
  try {
    await apiRequest(
      `/api/platform/sessions/${encodeURIComponent(sessionId.value)}/interactions/${encodeURIComponent(interactionId)}`,
      { method: 'POST', body: { decision } },
    );
    pendingInteraction.value = null;
    ElMessage.success(decision === 'allow' ? '已批准执行' : '已拒绝执行');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '提交审批失败');
  }
}

onMounted(loadAgents);
</script>

<style scoped>
.chat-workspace {
  display: grid;
  grid-template-columns: 268px minmax(0, 1fr);
  gap: 0;
  height: calc(100vh - 48px);
  background: var(--bg-surface);
}

/* Left Rail */
.agent-rail {
  background: var(--bg-canvas);
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rail-top {
  padding: 14px 12px 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.rail-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 10px;
}

.rail-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.icon-btn {
  margin-left: auto;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.14s ease;
}

.icon-btn:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.rail-list {
  flex: 1;
  padding: 8px;
}

.agent-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  margin-bottom: 3px;
  cursor: pointer;
  transition: all 0.14s ease;
}

.agent-card:hover {
  background: rgba(24, 24, 27, 0.035);
}

.agent-card.active {
  background: var(--bg-surface);
  border-color: var(--border-subtle);
  box-shadow: var(--shadow-xs);
}

.agent-avatar {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition: all 0.14s ease;
}

.agent-card.active .agent-avatar {
  background: var(--brand-primary);
  border-color: var(--brand-primary);
  color: #ffffff;
}

.agent-info {
  flex: 1;
  min-width: 0;
}

.agent-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.agent-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agent-id {
  font-size: 11px;
  color: var(--text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  margin-top: 2px;
}

.agent-desc {
  font-size: 11.5px;
  color: var(--text-secondary);
  margin-top: 3px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.45;
}

.rail-empty {
  padding-top: 32px;
}

/* Right Stage */
.chat-stage {
  background: var(--bg-surface);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.stage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 24px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  flex-shrink: 0;
}

.stage-agent {
  display: flex;
  align-items: center;
  gap: 11px;
}

.stage-avatar {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--brand-primary);
  color: #ffffff;
  font-weight: 600;
  font-size: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.stage-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.stage-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.stage-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.stage-sub code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--text-secondary);
}

.mini-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.mini-badge.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

/* Message Viewport */
.msg-viewport {
  flex: 1;
  overflow-y: auto;
  padding: 28px 32px;
  background: var(--bg-surface);
}

.empty-hero {
  max-width: 660px;
  margin: 56px auto 0;
  text-align: center;
}

.hero-icon {
  width: 44px;
  height: 44px;
  margin: 0 auto 16px;
  border-radius: 10px;
  background: var(--bg-subtle);
  color: var(--text-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-subtle);
}

.empty-hero h2 {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.empty-hero p {
  margin: 0 auto 28px;
  max-width: 500px;
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.starter-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  text-align: left;
}

.starter-card {
  padding: 13px 14px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  cursor: pointer;
  font-family: inherit;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.starter-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-canvas);
}

.starter-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 4px;
}

.starter-desc {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
}

.msg-thread {
  max-width: 780px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.msg-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.msg-row.user {
  justify-content: flex-end;
}

.msg-avatar.ai {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
  font-size: 10.5px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-top: 2px;
}

.msg-bubble {
  line-height: 1.65;
}

.msg-bubble.assistant {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  padding: 2px 0;
}

.msg-bubble.user {
  max-width: 78%;
  padding: 10px 15px;
  border-radius: 12px 12px 4px 12px;
  background: var(--brand-primary);
  color: #ffffff;
}

.msg-bubble.user :deep(.markdown-body) {
  color: #ffffff;
}

.msg-bubble.user :deep(.markdown-body code) {
  background: rgba(255, 255, 255, 0.16);
  color: #ffffff;
}

.tool-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.tool-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 500;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.tool-chip.running {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid #fde68a;
}

.tool-chip.done {
  background: var(--bg-canvas);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}

.tool-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.tool-chip.done .tool-dot {
  background: var(--success);
}

.tool-state {
  opacity: 0.72;
  font-size: 11px;
  font-family: var(--el-font-family);
}

.typing-dots {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 2px;
}

.typing-dots span {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-muted);
  animation: pulse 1.2s infinite ease-in-out;
}
.typing-dots span:nth-child(2) {
  animation-delay: 0.2s;
}
.typing-dots span:nth-child(3) {
  animation-delay: 0.4s;
}

@keyframes pulse {
  0%, 80%, 100% {
    opacity: 0.3;
    transform: scale(0.85);
  }
  40% {
    opacity: 1;
    transform: scale(1.1);
  }
}

/* HITL Card */
.hitl-card {
  padding: 14px 16px;
  border-radius: 10px;
  background: #fffbeb;
  border: 1px solid #fcd34d;
}

.hitl-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.hitl-badge {
  padding: 2px 7px;
  border-radius: 5px;
  background: #d97706;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
}

.hitl-tool {
  font-size: 13.5px;
  font-weight: 600;
  color: #78350f;
}

.hitl-pre {
  margin: 0 0 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: #18181b;
  color: #e4e4e7;
  font-size: 12px;
  max-height: 180px;
  overflow: auto;
}

.hitl-actions {
  display: flex;
  gap: 8px;
}

/* Composer Dock */
.composer-wrap {
  padding: 12px 24px 18px;
  background: var(--bg-surface);
}

.composer-dock {
  max-width: 780px;
  margin: 0 auto;
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
  background: var(--bg-surface);
  padding: 8px 12px 9px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
  box-shadow: var(--shadow-xs);
}

.composer-dock.focused {
  border-color: var(--brand-primary);
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.08);
}

.composer-input :deep(.el-textarea__inner) {
  border: none !important;
  box-shadow: none !important;
  padding: 4px 2px !important;
  background: transparent !important;
  font-size: 13.5px;
  line-height: 1.6;
}

.composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
  padding-top: 7px;
  border-top: 1px solid var(--border-hairline);
}

.shortcut-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.shortcut-hint kbd {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  font-family: inherit;
  font-size: 10.5px;
  color: var(--text-secondary);
}

.composer-btns {
  display: flex;
  gap: 8px;
}
</style>
