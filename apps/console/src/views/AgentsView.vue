<template>
  <div class="page-shell">
    <div class="page-hero">
      <div>
        <h1 class="page-hero-title">
          <span>智能体管理</span>
          <span class="count-pill">{{ agents.length }}</span>
        </h1>
        <p class="page-hero-sub">
          为每个业务智能体独立编排 AGENT.md、Skill 白名单、隔离 MCP Group 与 Bifrost 限流 Key，保存即热生效。
        </p>
      </div>
      <div class="page-hero-actions">
        <el-input
          v-model="keyword"
          placeholder="搜索 ID、名称或 MCP Group..."
          clearable
          style="width: 230px"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <div class="view-switch">
          <button
            type="button"
            class="view-switch-btn"
            :class="{ active: viewMode === 'cards' }"
            @click="viewMode = 'cards'"
          >
            卡片
          </button>
          <button
            type="button"
            class="view-switch-btn"
            :class="{ active: viewMode === 'table' }"
            @click="viewMode = 'table'"
          >
            列表
          </button>
        </div>
        <el-button @click="loadAll">
          <el-icon style="margin-right: 4px"><Refresh /></el-icon>
          刷新
        </el-button>
        <el-button type="primary" @click="openCreate">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>
          新建隔离智能体
        </el-button>
      </div>
    </div>

    <!-- Card Gallery View -->
    <div v-if="viewMode === 'cards'" v-loading="loading">
      <div v-if="filteredAgents.length > 0" class="agent-cards-grid">
        <div v-for="row in filteredAgents" :key="String(row.id)" class="agent-gallery-card">
          <div class="agc-head">
            <div class="agc-title-group">
              <div class="agc-title">{{ row.name }}</div>
              <span class="mono-chip">{{ row.id }}</span>
            </div>
            <el-tag
              size="small"
              :type="row.mode === 'autonomous' ? 'warning' : 'info'"
              effect="plain"
            >
              {{ row.mode || 'interactive' }}
            </el-tag>
          </div>

          <div class="agc-desc">
            {{ row.description || '暂无简介，可在编排配置中补充该智能体的适用场景说明。' }}
          </div>

          <div class="agc-meta">
            <span v-if="row.model" class="mono-chip">{{ row.model }}</span>
            <span v-else class="meta-pill">默认模型</span>
            <span v-if="row.mcpGroup" class="meta-pill">MCP: {{ row.mcpGroup }}</span>
            <span class="meta-pill">{{ Array.isArray(row.skills) ? row.skills.length : 0 }} Skills</span>
          </div>

          <div class="agc-foot">
            <el-button size="small" @click="goChat(String(row.id))">进入对话</el-button>
            <div class="agc-actions">
              <el-button link type="primary" @click="openEdit(String(row.id))">编排配置</el-button>
              <el-button link type="danger" @click="handleDelete(String(row.id))">删除</el-button>
            </div>
          </div>
        </div>
      </div>
      <el-card v-else shadow="never">
        <el-empty description="暂无智能体，点击右上角「新建隔离智能体」开始编排" :image-size="72" />
      </el-card>
    </div>

    <!-- Compact Table View -->
    <el-card v-else shadow="never" class="table-card">
      <el-table :data="filteredAgents" v-loading="loading">
        <el-table-column label="智能体" min-width="220">
          <template #default="{ row }">
            <div class="name-cell">
              <div class="name-main">{{ row.name }}</div>
              <span class="mono-chip">{{ row.id }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="运行模式" width="130">
          <template #default="{ row }">
            <el-tag
              size="small"
              :type="row.mode === 'autonomous' ? 'warning' : 'info'"
              effect="plain"
            >
              {{ row.mode || 'interactive' }}
            </el-tag>
          </template>
        </el-table-column>

        <el-table-column label="模型别名" width="180">
          <template #default="{ row }">
            <span v-if="row.model" class="mono-chip">{{ row.model }}</span>
            <span v-else class="muted">跟随全局默认</span>
          </template>
        </el-table-column>

        <el-table-column label="隔离 MCP Group" width="170">
          <template #default="{ row }">
            <span v-if="row.mcpGroup" class="mono-chip">{{ row.mcpGroup }}</span>
            <span v-else class="muted">未绑定（禁用 MCP）</span>
          </template>
        </el-table-column>

        <el-table-column label="Skill 白名单" min-width="200">
          <template #default="{ row }">
            <div v-if="(row.skills || []).length" class="tag-wrap">
              <el-tag v-for="s in row.skills" :key="s" size="small" type="info" effect="plain">
                {{ s }}
              </el-tag>
            </div>
            <span v-else class="muted">未挂载</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="180" fixed="right" align="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button link type="primary" @click="goChat(row.id)">对话</el-button>
              <el-button link type="primary" @click="openEdit(row.id)">编辑</el-button>
              <el-button link type="danger" @click="handleDelete(row.id)">删除</el-button>
            </div>
          </template>
        </el-table-column>

        <template #empty>
          <el-empty description="暂无智能体，点击右上角「新建隔离智能体」开始编排" :image-size="72" />
        </template>
      </el-table>
    </el-card>

    <el-drawer
      v-model="drawerVisible"
      :title="isEdit ? `编排智能体 · ${form.id}` : '新建隔离智能体'"
      size="60%"
    >
      <el-form :model="form" label-position="top" class="form-stack">
        <!-- Section 1: Basic Identity -->
        <div class="form-section">
          <div class="form-section-head">
            <span class="form-section-title">基础身份</span>
            <span class="form-section-sub">展示于对话台左侧智能体列表</span>
          </div>
          <el-row :gutter="16">
            <el-col :span="12">
              <el-form-item label="Agent ID（唯一标识）" required>
                <el-input v-model="form.id" :disabled="isEdit" placeholder="例如 ops-agent" />
                <div class="field-hint">创建后不可修改，建议使用小写字母与连字符</div>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="显示名称" required>
                <el-input v-model="form.name" placeholder="例如 运维排障助手" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="简要描述">
            <el-input v-model="form.description" placeholder="展示在对话台左侧卡片，帮助成员快速选择" />
          </el-form-item>
        </div>

        <!-- Section 2: Execution & Isolation -->
        <div class="form-section">
          <div class="form-section-head">
            <span class="form-section-title">执行策略与隔离边界</span>
            <span class="form-section-sub">独立模型、MCP 组、预算 Key 与 Skill 白名单</span>
          </div>

          <el-form-item label="运行模式">
            <el-radio-group v-model="form.mode">
              <el-radio-button value="interactive">interactive · 人工审批 (HITL)</el-radio-button>
              <el-radio-button value="autonomous">autonomous · 全自动执行</el-radio-button>
            </el-radio-group>
          </el-form-item>

          <el-row :gutter="16">
            <el-col :span="12">
              <el-form-item label="模型别名">
                <el-select
                  v-model="form.model"
                  filterable
                  allow-create
                  clearable
                  default-first-option
                  style="width: 100%"
                  placeholder="留空使用默认模型，可选择或手动输入"
                >
                  <el-option v-for="m in availableModels" :key="m" :label="m" :value="m" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="隔离 MCP Group">
                <el-input v-model="form.mcpGroup" placeholder="对应 MCPHub 分组名（如 ops），留空禁用 MCP" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="Bifrost Virtual Key（可选）">
            <el-input
              v-model="form.bifrostApiKey"
              type="password"
              show-password
              placeholder="独立限流与预算 Key（编辑留空保持不变）"
            />
          </el-form-item>

          <el-form-item label="Skill 白名单">
            <div v-if="availableSkills.length > 0" class="chip-picker">
              <button
                v-for="s in availableSkills"
                :key="s"
                type="button"
                class="chip-opt"
                :class="{ selected: form.skills.includes(s) }"
                @click="toggleSkill(s)"
              >
                <span>{{ form.skills.includes(s) ? '✓' : '+' }}</span>
                <span>{{ s }}</span>
              </button>
            </div>
            <div v-else class="field-hint">当前技能库暂无可选 Skill，请先在「Skill 技能库」中创建</div>
          </el-form-item>
        </div>

        <!-- Section 3: AGENT.md -->
        <el-form-item label="AGENT.md 系统指令">
          <div class="code-editor-shell">
            <div class="code-editor-bar">
              <div class="code-editor-meta">
                <span class="code-editor-filename">AGENT.md</span>
                <span>·</span>
                <span>{{ agentMdLineCount }} 行 · {{ form.agentMd.length }} 字符</span>
              </div>
              <div class="code-editor-tabs">
                <button
                  type="button"
                  class="code-editor-tab"
                  :class="{ active: !previewMd }"
                  @click="previewMd = false"
                >
                  编辑
                </button>
                <button
                  type="button"
                  class="code-editor-tab"
                  :class="{ active: previewMd }"
                  @click="previewMd = true"
                >
                  预览
                </button>
              </div>
            </div>
            <div v-if="previewMd" class="code-preview-pane markdown-body" v-html="renderedAgentMd" />
            <el-input
              v-else
              v-model="form.agentMd"
              type="textarea"
              :rows="11"
              placeholder="编写该智能体专属的 Markdown 角色定义与行为规范..."
            />
          </div>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="drawerVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">保存并热生效</el-button>
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { Plus, Refresh, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { apiRequest } from '@/api/http';
import { renderSafeMarkdown } from '@/utils/markdown';

const router = useRouter();
const loading = ref(false);
const saving = ref(false);
const drawerVisible = ref(false);
const isEdit = ref(false);
const previewMd = ref(false);
const viewMode = ref<'cards' | 'table'>('cards');
const keyword = ref('');
const agents = ref<Record<string, unknown>[]>([]);
const availableSkills = ref<string[]>([]);
const availableModels = ref<string[]>([]);

const filteredAgents = computed(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return agents.value;
  return agents.value.filter(
    (a) =>
      String(a.id ?? '').toLowerCase().includes(q) ||
      String(a.name ?? '').toLowerCase().includes(q) ||
      String(a.mcpGroup ?? '').toLowerCase().includes(q),
  );
});

const form = reactive({
  id: '',
  name: '',
  description: '',
  mode: 'interactive',
  model: '',
  mcpGroup: '',
  skills: [] as string[],
  bifrostApiKey: '',
  agentMd: '',
});

const agentMdLineCount = computed(() => (form.agentMd ? form.agentMd.split('\n').length : 0));
const renderedAgentMd = computed(() => renderSafeMarkdown(form.agentMd || ''));

function toggleSkill(skillName: string) {
  if (form.skills.includes(skillName)) {
    form.skills = form.skills.filter((s) => s !== skillName);
  } else {
    form.skills = [...form.skills, skillName];
  }
}

function goChat(agentId: string) {
  void router.push({ path: '/chat', query: { agent: agentId } });
}

async function loadAll() {
  loading.value = true;
  try {
    const [agentRes, skillRes, modelRes] = await Promise.all([
      apiRequest<{ agents: Record<string, unknown>[] }>('/api/platform/agents'),
      apiRequest<{ skills: { name: string }[] }>('/api/platform/skills').catch(() => ({ skills: [] })),
      apiRequest<{ models?: unknown[] }>('/api/platform/models').catch(() => ({ models: [] })),
    ]);
    agents.value = agentRes.agents ?? [];
    availableSkills.value = (skillRes.skills ?? []).map((s) => s.name);
    const rawModels = Array.isArray(modelRes?.models) ? modelRes.models : [];
    availableModels.value = rawModels
      .map((item) =>
        typeof item === 'string'
          ? item
          : item && typeof item === 'object'
            ? String(
                (item as Record<string, unknown>).id ??
                  (item as Record<string, unknown>).name ??
                  '',
              )
            : '',
      )
      .filter(Boolean);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载失败');
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  isEdit.value = false;
  previewMd.value = false;
  Object.assign(form, {
    id: '',
    name: '',
    description: '',
    mode: 'interactive',
    model: '',
    mcpGroup: '',
    skills: [],
    bifrostApiKey: '',
    agentMd: '# Role\n\n请在这里定义智能体的专属指令。',
  });
  drawerVisible.value = true;
}

async function openEdit(agentId: string) {
  try {
    const detail = await apiRequest<Record<string, unknown>>(
      `/api/platform/agents/${encodeURIComponent(agentId)}`,
    );
    isEdit.value = true;
    previewMd.value = false;
    Object.assign(form, {
      id: String(detail.id ?? agentId),
      name: String(detail.name ?? ''),
      description: String(detail.description ?? ''),
      mode: String(detail.mode ?? 'interactive'),
      model: String(detail.model ?? ''),
      mcpGroup: String(detail.mcpGroup ?? ''),
      skills: Array.isArray(detail.skills) ? [...detail.skills] : [],
      bifrostApiKey: '',
      agentMd: String(detail.agentMd ?? ''),
    });
    drawerVisible.value = true;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '读取智能体详情失败');
  }
}

async function handleSave() {
  if (!form.id.trim() || !form.name.trim()) {
    ElMessage.warning('Agent ID 和名称不能为空');
    return;
  }
  saving.value = true;
  try {
    const body: Record<string, unknown> = {
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      mode: form.mode,
      model: form.model.trim() || undefined,
      mcpGroup: form.mcpGroup.trim() || undefined,
      skills: form.skills,
      agentMd: form.agentMd,
    };
    if (form.bifrostApiKey.trim()) {
      body.bifrostApiKey = form.bifrostApiKey.trim();
    }
    await apiRequest(`/api/platform/agents/${encodeURIComponent(form.id.trim())}`, {
      method: 'PUT',
      body,
    });
    ElMessage.success('智能体配置已保存并热生效');
    drawerVisible.value = false;
    await loadAll();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function handleDelete(agentId: string) {
  await ElMessageBox.confirm(`确认删除智能体 "${agentId}" 吗？`, '危险操作', { type: 'warning' });
  await apiRequest(`/api/platform/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
  ElMessage.success('已删除');
  await loadAll();
}

onMounted(loadAll);
</script>

<style scoped>
.agent-cards-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 1120px) {
  .agent-cards-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .agent-cards-grid {
    grid-template-columns: 1fr;
  }
}

.agent-gallery-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: var(--shadow-xs);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.agent-gallery-card:hover {
  border-color: var(--border-strong);
  box-shadow: var(--shadow-sm);
}

.agc-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.agc-title-group {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  min-width: 0;
}

.agc-title {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--text-primary);
  letter-spacing: -0.015em;
}

.agc-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.55;
  min-height: 38px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.agc-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.meta-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.agc-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 10px;
  border-top: 1px solid #f4f4f5;
  margin-top: auto;
}

.agc-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.name-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.name-main {
  font-weight: 600;
  color: var(--text-primary);
}
.tag-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.muted {
  color: var(--text-muted);
  font-size: 12.5px;
}
</style>
