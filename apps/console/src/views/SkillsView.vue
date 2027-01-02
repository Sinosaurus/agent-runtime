<template>
  <div class="page-shell">
    <div class="page-hero">
      <div>
        <h1 class="page-hero-title">
          <span>Skill 技能库</span>
          <span class="count-pill">{{ skills.length }}</span>
        </h1>
        <p class="page-hero-sub">
          以离线导入（.zip 目录包或单文件 SKILL.md）为主，同时支持在线查看文件树与热更新微调。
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
        <el-button @click="openCreate">
          <el-icon style="margin-right: 4px"><Plus /></el-icon>
          新建 Skill
        </el-button>
        <el-button type="primary" @click="openImportDialog">
          <el-icon style="margin-right: 4px"><UploadFilled /></el-icon>
          导入 Skill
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

        <el-table-column label="文件 / 体积" width="160">
          <template #default="{ row }">
            <span class="meta-text">
              {{ row.fileCount ?? 1 }} 个文件 · {{ formatBytes(row.sizeBytes) }}
            </span>
          </template>
        </el-table-column>

        <el-table-column prop="updatedAt" label="最近更新" width="186">
          <template #default="{ row }">
            <span class="time-text">{{ formatTime(row.updatedAt) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="250" align="right" fixed="right">
          <template #default="{ row }">
            <div class="row-actions">
              <el-button link type="primary" @click="openEdit(row.name)">查看 / 编辑</el-button>
              <el-button link type="primary" @click="handleExport(row.name)">
                <el-icon style="margin-right: 2px"><Download /></el-icon>
                导出
              </el-button>
              <el-button link type="danger" @click="handleDelete(row.name)">删除</el-button>
            </div>
          </template>
        </el-table-column>

        <template #empty>
          <el-empty description="暂无 Skill，点击右上角「导入 Skill」上传 .zip 包或 SKILL.md" :image-size="72" />
        </template>
      </el-table>
    </el-card>

    <!-- 导入 Skill 弹窗 -->
    <el-dialog
      v-model="importDialogVisible"
      title="导入 Skill 离线包"
      width="520px"
      :close-on-click-modal="false"
    >
      <el-form label-position="top" class="form-stack">
        <el-form-item label="选择文件（支持 .zip 目录包或单文件 .md）" required>
          <el-upload
            drag
            :auto-upload="false"
            :limit="1"
            accept=".zip,.md,.markdown"
            :file-list="uploadFileList"
            :on-change="handleFileChange"
            :on-remove="handleFileRemove"
            :on-exceed="handleFileExceed"
            class="skill-uploader"
          >
            <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
            <div class="el-upload__text">
              拖拽文件到此处，或 <em>点击选择文件</em>
            </div>
            <template #tip>
              <div class="el-upload__tip">
                .zip 包内需包含 SKILL.md（支持自动剥离单层顶层目录），单包上限 20MB，内置防路径穿越与 Zip Bomb 校验。
              </div>
            </template>
          </el-upload>
        </el-form-item>

        <el-form-item label="指定 Skill 名称（可选）">
          <el-input
            v-model="importForm.name"
            placeholder="留空则优先读取 SKILL.md 的 name 或目录名"
            clearable
          />
        </el-form-item>

        <el-form-item>
          <el-checkbox v-model="importForm.overwrite">
            若同名 Skill 已存在，直接覆盖（支持原子替换）
          </el-checkbox>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="importDialogVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="importing"
          :disabled="!importForm.file"
          @click="submitImport(importForm.overwrite)"
        >
          开始导入
        </el-button>
      </template>
    </el-dialog>

    <!-- 新建 / 编辑 Skill 抽屉 -->
    <el-drawer
      v-model="drawerVisible"
      :title="isEdit ? `Skill 详情与微调 · ${form.name}${isDirty ? ' *' : ''}` : '新建 Skill'"
      :size="isEdit ? '74%' : '58%'"
      :before-close="handleDrawerBeforeClose"
    >
      <template v-if="!isEdit">
        <el-form :model="form" label-position="top" class="form-stack">
          <div class="form-section">
            <div class="form-section-head">
              <span class="form-section-title">技能标识</span>
              <span class="form-section-sub">作为智能体白名单中的唯一引用名</span>
            </div>
            <el-form-item label="Skill 标识名称" required>
              <el-input v-model="form.name" placeholder="例如 k8s-audit" />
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
      </template>

      <template v-else>
        <div class="skill-workspace">
          <aside class="skill-file-sidebar">
            <div class="sidebar-head">
              <span class="sidebar-title">包内文件 ({{ skillFiles.length }})</span>
              <el-button link type="primary" size="small" @click="handleAddAuxFile">
                + 新建文件
              </el-button>
            </div>
            <div class="file-list">
              <template v-for="node in flattenedFileTree" :key="`${node.type}:${node.path}`">
                <button
                  v-if="node.type === 'dir'"
                  type="button"
                  class="tree-row tree-dir-row"
                  :style="{ paddingLeft: `${8 + node.depth * 14}px` }"
                  :title="node.path"
                  @click="toggleDir(node.path)"
                >
                  <el-icon class="tree-chevron" :class="{ expanded: !collapsedDirs.has(node.path) }">
                    <ArrowRight />
                  </el-icon>
                  <el-icon class="tree-icon tree-folder-icon">
                    <Folder v-if="collapsedDirs.has(node.path)" />
                    <FolderOpened v-else />
                  </el-icon>
                  <span class="tree-name">{{ node.name }}</span>
                  <span class="tree-meta">{{ node.fileCount }}</span>
                </button>
                <button
                  v-else
                  type="button"
                  class="tree-row tree-file-row"
                  :class="{ active: activeFilePath === node.path }"
                  :style="{ paddingLeft: `${24 + node.depth * 14}px` }"
                  :title="node.path"
                  @click="node.file && selectFile(node.file)"
                >
                  <el-icon class="tree-icon tree-file-icon">
                    <Document />
                  </el-icon>
                  <span class="tree-name">{{ node.name }}</span>
                  <span class="tree-size" :class="{ 'has-delete': node.path !== 'SKILL.md' }">
                    {{ formatBytes(node.file?.sizeBytes) }}
                  </span>
                  <el-button
                    v-if="node.path !== 'SKILL.md'"
                    link
                    type="danger"
                    size="small"
                    class="file-delete-btn"
                    @click.stop="handleDeleteAuxFile(node.path)"
                  >
                    删除
                  </el-button>
                </button>
              </template>
            </div>
            <div class="sidebar-footer">
              <el-button style="width: 100%" @click="handleExport(form.name)">
                <el-icon style="margin-right: 4px"><Download /></el-icon>
                导出为 .zip
              </el-button>
            </div>
          </aside>

          <section class="skill-file-editor" v-loading="fileLoading">
            <div v-if="!activeFileIsText" class="binary-placeholder">
              <div class="binary-title">{{ activeFilePath }}</div>
              <div class="binary-sub">
                非文本资源文件（{{ formatBytes(activeFileSize) }}），暂不支持在线编辑。<br />
                如需更新，请导出 .zip 修改后重新导入覆盖。
              </div>
            </div>
            <div v-else class="code-editor-shell" :class="{ 'is-ide': isCodeEditorMode }">
              <div class="code-editor-bar">
                <div class="code-editor-meta">
                  <span class="code-editor-filename">{{ activeFilePath }}</span>
                  <span v-if="isCodeEditorMode" class="code-lang-badge">{{ activeLanguageLabel }}</span>
                  <span>·</span>
                  <span>{{ contentLineCount }} 行 · {{ form.content.length }} 字符</span>
                </div>
                <div v-if="isActiveMarkdown" class="code-editor-tabs">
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
              <div
                v-if="previewMd && isActiveMarkdown"
                class="code-preview-pane markdown-body"
                v-html="renderedPreview"
              />
              <CodeEditor
                v-else-if="isCodeEditorMode"
                :key="`${form.name}:${activeFilePath}`"
                v-model="form.content"
                :filename="activeFilePath"
                :language="activeCodeLanguage"
                :placeholder="activeCodeLanguage === 'shell' ? '#!/usr/bin/env bash' : '编辑文件内容...'"
              />
              <el-input
                v-else
                v-model="form.content"
                type="textarea"
                :rows="22"
                placeholder="编辑文件内容..."
              />
            </div>
          </section>
        </div>
      </template>

      <template #footer>
        <el-button @click="handleDrawerCancel">取消</el-button>
        <el-button
          v-if="!isEdit || activeFileIsText"
          type="primary"
          :loading="saving"
          @click="handleSave"
        >
          {{ isEdit ? `保存 ${activeFilePath}` : '创建并热生效' }}
        </el-button>
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import {
  ArrowRight,
  Document,
  Download,
  Folder,
  FolderOpened,
  Plus,
  Refresh,
  Search,
  UploadFilled,
} from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox, type UploadFile, type UploadUserFile } from 'element-plus';
import { computed, onMounted, reactive, ref } from 'vue';
import { ApiError, apiDownloadBlob, apiRequest } from '@/api/http';
import CodeEditor from '@/components/CodeEditor.vue';
import { detectCodeLanguage, getLanguageLabel } from '@/utils/highlight';
import { renderSafeMarkdown } from '@/utils/markdown';

interface SkillFileItem {
  path: string;
  sizeBytes: number;
  isText: boolean;
}

const loading = ref(false);
const saving = ref(false);
const importing = ref(false);
const fileLoading = ref(false);
const drawerVisible = ref(false);
const importDialogVisible = ref(false);
const isEdit = ref(false);
const previewMd = ref(false);
const keyword = ref('');
const skills = ref<Record<string, unknown>[]>([]);

const form = reactive({ name: '', content: '' });
const savedContent = ref('');
const skillFiles = ref<SkillFileItem[]>([]);
const activeFilePath = ref('SKILL.md');
const activeFileIsText = ref(true);
const activeFileSize = ref(0);
let fileLoadSeq = 0;

const isDirty = computed(
  () => isEdit.value && activeFileIsText.value && form.content !== savedContent.value,
);

const uploadFileList = ref<UploadUserFile[]>([]);
const importForm = reactive<{ file: File | null; name: string; overwrite: boolean }>({
  file: null,
  name: '',
  overwrite: false,
});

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
const isActiveMarkdown = computed(() => /\.(md|markdown)$/i.test(activeFilePath.value));
const activeCodeLanguage = computed(() => detectCodeLanguage(activeFilePath.value, form.content));
const activeLanguageLabel = computed(() => getLanguageLabel(activeCodeLanguage.value, activeFilePath.value));
const isCodeEditorMode = computed(() => !isActiveMarkdown.value && activeCodeLanguage.value !== 'text');
const renderedPreview = computed(() => renderSafeMarkdown(form.content || ''));

interface TreeDirBuilder {
  name: string;
  path: string;
  dirs: Map<string, TreeDirBuilder>;
  files: SkillFileItem[];
}

interface SkillTreeRow {
  type: 'dir' | 'file';
  name: string;
  path: string;
  depth: number;
  file?: SkillFileItem;
  fileCount?: number;
}

const collapsedDirs = ref<Set<string>>(new Set());

function countFilesInDir(dir: TreeDirBuilder): number {
  let total = dir.files.length;
  for (const child of dir.dirs.values()) {
    total += countFilesInDir(child);
  }
  return total;
}

function toggleDir(dirPath: string) {
  const next = new Set(collapsedDirs.value);
  if (next.has(dirPath)) {
    next.delete(dirPath);
  } else {
    next.add(dirPath);
  }
  collapsedDirs.value = next;
}

function expandAncestors(filePath: string) {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 1) return;
  const next = new Set(collapsedDirs.value);
  let changed = false;
  let current = '';
  for (let i = 0; i < parts.length - 1; i++) {
    current = current ? `${current}/${parts[i]}` : parts[i]!;
    if (next.delete(current)) {
      changed = true;
    }
  }
  if (changed) {
    collapsedDirs.value = next;
  }
}

const flattenedFileTree = computed<SkillTreeRow[]>(() => {
  const root: TreeDirBuilder = { name: '', path: '', dirs: new Map(), files: [] };

  for (const file of skillFiles.value) {
    const parts = file.path.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      const nextPath = cur.path ? `${cur.path}/${seg}` : seg;
      let nextDir = cur.dirs.get(seg);
      if (!nextDir) {
        nextDir = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        cur.dirs.set(seg, nextDir);
      }
      cur = nextDir;
    }
    cur.files.push(file);
  }

  const rows: SkillTreeRow[] = [];
  const walk = (dir: TreeDirBuilder, depth: number) => {
    // 根目录优先置顶 SKILL.md，其余按目录在前、文件在后字母序排列
    const rootSkillMd = depth === 0 ? dir.files.find((f) => f.path === 'SKILL.md') : undefined;
    if (rootSkillMd) {
      rows.push({
        type: 'file',
        name: 'SKILL.md',
        path: rootSkillMd.path,
        depth,
        file: rootSkillMd,
      });
    }

    // oxlint-disable-next-line unicorn/no-array-sort
    const sortedDirs = Array.from(dir.dirs.values()).sort((a, b) => a.name.localeCompare(b.name));
    for (const childDir of sortedDirs) {
      rows.push({
        type: 'dir',
        name: childDir.name,
        path: childDir.path,
        depth,
        fileCount: countFilesInDir(childDir),
      });
      if (!collapsedDirs.value.has(childDir.path)) {
        walk(childDir, depth + 1);
      }
    }

    const sortedFiles = dir.files
      .filter((f) => f !== rootSkillMd)
      // oxlint-disable-next-line unicorn/no-array-sort
      .sort((a, b) => a.path.localeCompare(b.path));
    for (const f of sortedFiles) {
      const segs = f.path.split('/');
      rows.push({
        type: 'file',
        name: segs[segs.length - 1] ?? f.path,
        path: f.path,
        depth,
        file: f,
      });
    }
  };

  walk(root, 0);
  return rows;
});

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

function openImportDialog() {
  importForm.file = null;
  importForm.name = '';
  importForm.overwrite = false;
  uploadFileList.value = [];
  importDialogVisible.value = true;
}

function handleFileChange(uploadFile: UploadFile) {
  importForm.file = uploadFile.raw ?? null;
  uploadFileList.value = [uploadFile];
}

function handleFileRemove() {
  importForm.file = null;
  uploadFileList.value = [];
}

function handleFileExceed(files: File[]) {
  const next = files[0];
  if (!next) return;
  importForm.file = next;
  uploadFileList.value = [{ name: next.name, size: next.size, raw: next } as UploadUserFile];
}

async function submitImport(overwrite: boolean) {
  if (!importForm.file) {
    ElMessage.warning('请先选择要导入的 .zip 或 .md 文件');
    return;
  }
  importing.value = true;
  try {
    const fd = new FormData();
    fd.append('file', importForm.file);
    if (importForm.name.trim()) {
      fd.append('name', importForm.name.trim());
    }
    if (overwrite) {
      fd.append('overwrite', 'true');
    }

    const res = await apiRequest<{
      skill: { name: string };
      importedFiles: number;
      overwritten: boolean;
    }>('/api/platform/skills/import', {
      method: 'POST',
      body: fd,
    });

    ElMessage.success(
      `已${res.overwritten ? '覆盖' : '导入'} Skill「${res.skill.name}」（共 ${res.importedFiles} 个文件）`,
    );
    importDialogVisible.value = false;
    await loadSkills();
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && !overwrite) {
      importing.value = false;
      try {
        await ElMessageBox.confirm(
          '平台中已存在同名 Skill，是否直接覆盖原有内容？',
          '发现同名 Skill',
          {
            confirmButtonText: '覆盖导入',
            cancelButtonText: '取消',
            type: 'warning',
          },
        );
        await submitImport(true);
      } catch {
        // 用户取消覆盖
      }
      return;
    }
    ElMessage.error(err instanceof Error ? err.message : '导入 Skill 失败');
  } finally {
    importing.value = false;
  }
}

function openCreate() {
  isEdit.value = false;
  previewMd.value = false;
  activeFilePath.value = 'SKILL.md';
  activeFileIsText.value = true;
  form.name = '';
  form.content = '---\nname: sample-skill\ndescription: 技能用途说明\n---\n\n请在这里编写技能步骤。';
  savedContent.value = form.content;
  drawerVisible.value = true;
}

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!isDirty.value) return true;
  try {
    await ElMessageBox.confirm(
      `「${activeFilePath.value}」有未保存的修改，确定放弃修改吗？`,
      '未保存的更改',
      {
        confirmButtonText: '放弃修改',
        cancelButtonText: '继续编辑',
        type: 'warning',
      },
    );
    return true;
  } catch {
    return false;
  }
}

async function handleDrawerBeforeClose(done: () => void) {
  if (await confirmDiscardIfDirty()) {
    savedContent.value = form.content;
    done();
  }
}

async function handleDrawerCancel() {
  if (await confirmDiscardIfDirty()) {
    savedContent.value = form.content;
    drawerVisible.value = false;
  }
}

async function openEdit(name: string) {
  fileLoadSeq += 1;
  const detail = await apiRequest<{
    name: string;
    content: string;
    sizeBytes: number;
    files?: SkillFileItem[];
  }>(`/api/platform/skills/${encodeURIComponent(name)}`);
  isEdit.value = true;
  previewMd.value = false;
  form.name = detail.name;
  form.content = detail.content;
  savedContent.value = detail.content;
  skillFiles.value = detail.files?.length
    ? detail.files
    : [{ path: 'SKILL.md', sizeBytes: detail.sizeBytes ?? detail.content.length, isText: true }];
  activeFilePath.value = 'SKILL.md';
  activeFileIsText.value = true;
  activeFileSize.value = skillFiles.value[0]?.sizeBytes ?? 0;
  collapsedDirs.value = new Set();
  drawerVisible.value = true;
}

async function selectFile(file: SkillFileItem, skipDirtyCheck = false) {
  if (file.path === activeFilePath.value && !fileLoading.value) return;
  if (!skipDirtyCheck && !(await confirmDiscardIfDirty())) return;

  const seq = ++fileLoadSeq;
  expandAncestors(file.path);
  activeFilePath.value = file.path;
  activeFileIsText.value = file.isText;
  activeFileSize.value = file.sizeBytes;
  previewMd.value = false;

  if (!file.isText) {
    form.content = '';
    savedContent.value = '';
    fileLoading.value = false;
    return;
  }

  fileLoading.value = true;
  try {
    const res = await apiRequest<{ content: string; sizeBytes: number; isText: boolean }>(
      `/api/platform/skills/${encodeURIComponent(form.name)}/file?path=${encodeURIComponent(file.path)}`,
    );
    if (seq !== fileLoadSeq) return;
    activeFileIsText.value = res.isText;
    activeFileSize.value = res.sizeBytes;
    form.content = res.content ?? '';
    savedContent.value = form.content;
  } catch (err) {
    if (seq !== fileLoadSeq) return;
    ElMessage.error(err instanceof Error ? err.message : '读取文件失败');
  } finally {
    if (seq === fileLoadSeq) {
      fileLoading.value = false;
    }
  }
}

async function handleAddAuxFile() {
  try {
    const { value } = await ElMessageBox.prompt(
      '请输入相对路径，例如 references/guide.md 或 scripts/check.sh',
      '新建辅助文本文件',
      {
        confirmButtonText: '创建',
        cancelButtonText: '取消',
        inputPlaceholder: 'references/guide.md',
        inputValidator: (v) => {
          const trimmed = v.trim();
          if (!trimmed) return '路径不能为空';
          if (trimmed.startsWith('/') || trimmed.includes('..')) return '请输入合法的相对路径';
          return true;
        },
      },
    );
    const relPath = value.trim().replace(/^\/+/, '');
    await apiRequest(`/api/platform/skills/${encodeURIComponent(form.name)}/file`, {
      method: 'PUT',
      body: { path: relPath, content: '' },
    });
    ElMessage.success(`已创建 ${relPath}`);
    await refreshDetailFiles(relPath);
  } catch {
    // 取消输入
  }
}

async function handleDeleteAuxFile(relPath: string) {
  try {
    await ElMessageBox.confirm(`确认删除文件「${relPath}」吗？`, '确认删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch {
    return;
  }
  try {
    await apiRequest(
      `/api/platform/skills/${encodeURIComponent(form.name)}/file?path=${encodeURIComponent(relPath)}`,
      { method: 'DELETE' },
    );
    ElMessage.success('文件已删除');
    await refreshDetailFiles(activeFilePath.value === relPath ? 'SKILL.md' : activeFilePath.value);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除文件失败');
  }
}

async function refreshDetailFiles(targetPath: string) {
  const detail = await apiRequest<{
    files?: SkillFileItem[];
    content: string;
    sizeBytes: number;
  }>(`/api/platform/skills/${encodeURIComponent(form.name)}`);
  skillFiles.value = detail.files ?? [];
  const next = skillFiles.value.find((f) => f.path === targetPath) ?? skillFiles.value[0];
  if (next) {
    activeFilePath.value = '';
    await selectFile(next, true);
  }
  await loadSkills();
}

async function handleSave() {
  if (!form.name.trim()) {
    ElMessage.warning('Skill 名称不能为空');
    return;
  }
  if (!isEdit.value && !form.content.trim()) {
    ElMessage.warning('SKILL.md 内容不能为空');
    return;
  }
  saving.value = true;
  try {
    if (!isEdit.value || activeFilePath.value === 'SKILL.md') {
      await apiRequest(`/api/platform/skills/${encodeURIComponent(form.name.trim())}`, {
        method: 'PUT',
        body: { content: form.content },
      });
      ElMessage.success('SKILL.md 已保存并热生效');
    } else {
      await apiRequest(`/api/platform/skills/${encodeURIComponent(form.name.trim())}/file`, {
        method: 'PUT',
        body: { path: activeFilePath.value, content: form.content },
      });
      ElMessage.success(`${activeFilePath.value} 已保存并热生效`);
    }
    savedContent.value = form.content;
    if (!isEdit.value) {
      drawerVisible.value = false;
    } else {
      await refreshDetailFiles(activeFilePath.value);
      return;
    }
    await loadSkills();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function handleExport(name: string) {
  try {
    const { blob, filename } = await apiDownloadBlob(
      `/api/platform/skills/${encodeURIComponent(name)}/export`,
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || `${name}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '导出 Skill 失败');
  }
}

async function handleDelete(name: string) {
  try {
    await ElMessageBox.confirm(`确认删除 Skill「${name}」及其全部文件吗？`, '确认删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch {
    return;
  }
  await apiRequest(`/api/platform/skills/${encodeURIComponent(name)}`, { method: 'DELETE' });
  ElMessage.success('已删除');
  await loadSkills();
}

function formatBytes(bytes: unknown): string {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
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
.meta-text {
  font-size: 12.5px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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
.skill-uploader {
  width: 100%;
}
.skill-workspace {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 16px;
  min-height: 520px;
}
.skill-file-sidebar {
  border: 1px solid var(--border-color, #e4e7ed);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  background: var(--bg-soft, #f8f9fb);
}
.sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.sidebar-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}
.file-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  overflow-y: auto;
}
.tree-row {
  width: 100%;
  border: 1px solid transparent;
  background: transparent;
  border-radius: 6px;
  padding: 5px 8px;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.tree-row:hover {
  background: rgba(9, 9, 11, 0.05);
}
.tree-file-row.active {
  background: rgba(9, 9, 11, 0.08);
  border-color: rgba(9, 9, 11, 0.1);
}
.tree-file-row.active .tree-name {
  font-weight: 600;
  color: var(--text-primary);
}
.tree-chevron {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
  transition: transform 0.15s ease;
}
.tree-chevron.expanded {
  transform: rotate(90deg);
}
.tree-icon {
  font-size: 14px;
  flex-shrink: 0;
}
.tree-folder-icon {
  color: var(--text-secondary);
}
.tree-file-icon {
  color: var(--text-muted);
}
.tree-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--text-regular);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tree-dir-row .tree-name {
  font-weight: 500;
  color: var(--text-primary);
}
.tree-meta,
.tree-size {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.file-delete-btn {
  display: none;
  flex-shrink: 0;
  padding: 0 2px !important;
  height: auto !important;
}
.tree-file-row:hover .tree-size.has-delete {
  display: none;
}
.tree-file-row:hover .file-delete-btn {
  display: inline-flex;
}
.sidebar-footer {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-color, #e4e7ed);
}
.skill-file-editor {
  min-width: 0;
}
.code-editor-shell.is-ide {
  background: #18181b;
  border-color: #27272a;
}
.code-editor-shell.is-ide:focus-within {
  border-color: #52525b;
  box-shadow: 0 0 0 3px rgba(24, 24, 27, 0.14);
}
.code-editor-shell.is-ide .code-editor-bar {
  background: #141417;
  border-bottom-color: #27272a;
}
.code-editor-shell.is-ide .code-editor-meta {
  color: #71717a;
}
.code-editor-shell.is-ide .code-editor-filename {
  color: #e4e4e7;
}
.code-lang-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 4px;
  background: #27272a;
  border: 1px solid #3f3f46;
  color: #d4d4d8;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.4;
}
.code-editor-shell :deep(.el-textarea__inner) {
  resize: none;
}
.binary-placeholder {
  border: 1px dashed var(--border-color, #dcdfe6);
  border-radius: 10px;
  padding: 64px 24px;
  text-align: center;
  color: var(--text-secondary);
}
.binary-title {
  font-size: 14px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--text-primary);
  margin-bottom: 8px;
}
.binary-sub {
  font-size: 13px;
  line-height: 1.65;
}
</style>
