<template>
  <div class="page-shell">
    <div class="page-hero">
      <div>
        <h1 class="page-hero-title">
          <span>Skill 技能库</span>
          <span class="count-pill">{{ skills.length }}</span>
        </h1>
        <p class="page-hero-sub">
          沉淀团队标准作业流程（SKILL.md），按需挂载至不同智能体白名单，修改后实时热更新。
        </p>
      </div>
      <div class="page-hero-actions">
        <el-input
          v-model="keyword"
          placeholder="搜索 Skill 名称或描述..."
          clearable
          style="width: 240px"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>
        <el-button @click="loadSkills">
          <el-icon style="margin-right: 4px"><Refresh /></el-icon>
          刷新
        </el-button>
        <el-button type="primary" @click="openCreate">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>
          新增 Skill
        </el-button>
      </div>
    </div>

    <el-card shadow="never" class="table-card">
      <el-table :data="filteredSkills" v-loading="loading">
        <el-table-column label="Skill 名称" width="240">
          <template #default="{ row }">
            <span class="mono-chip">{{ row.name }}</span>
          </template>
        </el-table-column>

        <el-table-column prop="description" label="用途说明" min-width="260">
          <template #default="{ row }">
            <span class="desc-text">{{ row.description || '暂无描述' }}</span>
          </template>
        </el-table-column>

        <el-table-column prop="updatedAt" label="最近更新" width="186">
          <template #default="{ row }">
            <span class="time-text">{{ formatTime(row.updatedAt) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="210" align="right" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button link type="primary" @click="openEdit(row.name)">编辑 SKILL.md</el-button>
              <el-button link type="danger" @click="handleDelete(row.name)">删除</el-button>
            </div>
          </template>
        </el-table-column>

        <template #empty>
          <el-empty description="暂无 Skill，点击右上角「新增 Skill」创建" :image-size="72" />
        </template>
      </el-table>
    </el-card>

    <el-drawer
      v-model="drawerVisible"
      :title="isEdit ? `编辑 Skill · ${form.name}` : '新增 Skill'"
      size="58%"
    >
      <el-form :model="form" label-position="top" class="form-stack">
        <div class="form-section">
          <div class="form-section-head">
            <span class="form-section-title">技能标识</span>
            <span class="form-section-sub">作为智能体白名单中的唯一引用名</span>
          </div>
          <el-form-item label="Skill 标识名称" required>
            <el-input v-model="form.name" :disabled="isEdit" placeholder="例如 k8s-audit" />
            <div class="field-hint">创建后不可修改，建议使用小写字母与连字符命名</div>
          </el-form-item>
        </div>

        <el-form-item label="SKILL.md 内容（支持 YAML Frontmatter）" required>
          <div class="code-editor-shell">
            <div class="code-editor-bar">
              <div class="code-editor-meta">
                <span class="code-editor-filename">SKILL.md</span>
                <span>·</span>
                <span>{{ contentLineCount }} 行 · {{ form.content.length }} 字符</span>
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
            <div v-if="previewMd" class="code-preview-pane markdown-body" v-html="renderedPreview" />
            <el-input
              v-else
              v-model="form.content"
              type="textarea"
              :rows="18"
              placeholder="编写技能步骤与规范..."
            />
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="drawerVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">热更新保存</el-button>
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { Plus, Refresh, Search } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { apiRequest } from '@/api/http';
import { renderSafeMarkdown } from '@/utils/markdown';

const loading = ref(false);
const saving = ref(false);
const drawerVisible = ref(false);
const isEdit = ref(false);
const previewMd = ref(false);
const keyword = ref('');
const skills = ref<Record<string, unknown>[]>([]);
const form = reactive({ name: '', content: '' });

const filteredSkills = computed(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return skills.value;
  return skills.value.filter(
    (s) =>
      String(s.name ?? '').toLowerCase().includes(q) ||
      String(s.description ?? '').toLowerCase().includes(q),
  );
});

const contentLineCount = computed(() => (form.content ? form.content.split('\n').length : 0));
const renderedPreview = computed(() => renderSafeMarkdown(form.content || ''));

async function loadSkills() {
  loading.value = true;
  try {
    const res = await apiRequest<{ skills: Record<string, unknown>[] }>('/api/platform/skills');
    skills.value = res.skills ?? [];
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载 Skill 失败');
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  isEdit.value = false;
  previewMd.value = false;
  form.name = '';
  form.content = '---\nname: sample-skill\ndescription: 技能用途说明\n---\n\n请在这里编写技能步骤。';
  drawerVisible.value = true;
}

async function openEdit(name: string) {
  const detail = await apiRequest<{ name: string; content: string }>(
    `/api/platform/skills/${encodeURIComponent(name)}`,
  );
  isEdit.value = true;
  previewMd.value = false;
  form.name = detail.name;
  form.content = detail.content;
  drawerVisible.value = true;
}

async function handleSave() {
  if (!form.name.trim() || !form.content.trim()) {
    ElMessage.warning('名称和内容不能为空');
    return;
  }
  saving.value = true;
  try {
    await apiRequest(`/api/platform/skills/${encodeURIComponent(form.name.trim())}`, {
      method: 'PUT',
      body: { content: form.content },
    });
    ElMessage.success('SKILL.md 已保存并热生效');
    drawerVisible.value = false;
    await loadSkills();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function handleDelete(name: string) {
  await ElMessageBox.confirm(`确认删除 Skill "${name}" 吗？`, '确认', { type: 'warning' });
  await apiRequest(`/api/platform/skills/${encodeURIComponent(name)}`, { method: 'DELETE' });
  ElMessage.success('已删除');
  await loadSkills();
}

function formatTime(iso: unknown): string {
  if (!iso || typeof iso !== 'string') return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

onMounted(loadSkills);
</script>

<style scoped>
.desc-text {
  color: var(--text-regular);
}
.time-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  white-space: nowrap;
}
.row-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
