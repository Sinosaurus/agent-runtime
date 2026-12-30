<template>
  <el-drawer
    :model-value="modelValue"
    size="780px"
    destroy-on-close
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="drawer-head">
        <div class="drawer-head-left">
          <span class="drawer-title">{{ activeServer?.name || 'MCP Server 详情' }}</span>
          <el-tag v-if="activeServer?.type" size="small" type="info" effect="plain">
            {{ activeServer.type }}
          </el-tag>
          <el-tag size="small" :type="connectionTagType" effect="light">
            {{ connectionStatusLabel }}
          </el-tag>
        </div>
        <div class="drawer-head-actions">
          <el-button size="small" :loading="loadingDetail" @click="fetchDetail">
            <el-icon style="margin-right: 4px"><Refresh /></el-icon>
            刷新
          </el-button>
          <el-button size="small" type="primary" plain :loading="reloading" @click="handleReload">
            重连并拉取工具
          </el-button>
        </div>
      </div>
    </template>

    <div v-loading="loadingDetail" class="inspector-body">
      <el-alert
        v-if="serverErrorText"
        type="error"
        :closable="false"
        show-icon
        class="mb-16"
        :title="`MCPHub 连接异常：${serverErrorText}`"
      />

      <!-- 顶部概览条 -->
      <div class="meta-strip mb-16">
        <div class="meta-item">
          <span class="meta-label">接入地址 / 命令</span>
          <code class="meta-code">{{ endpointDisplay }}</code>
        </div>
        <div class="meta-stats">
          <div class="stat-pill">
            <span class="stat-num">{{ toolList.length }}</span>
            <span class="stat-label">Tools</span>
          </div>
          <div class="stat-pill">
            <span class="stat-num">{{ promptList.length }}</span>
            <span class="stat-label">Prompts</span>
          </div>
          <div class="stat-pill">
            <span class="stat-num">{{ resourceList.length }}</span>
            <span class="stat-label">Resources</span>
          </div>
        </div>
      </div>

      <el-tabs v-model="activeTab">
        <!-- Tab 1: 工具与参数文档 -->
        <el-tab-pane :label="`工具与参数 (${toolList.length})`" name="tools">
          <div class="tools-toolbar mb-12">
            <el-input
              v-model="toolKeyword"
              clearable
              placeholder="搜索工具名称或功能描述..."
              size="small"
              style="max-width: 320px"
            />
            <span class="muted">共 {{ filteredTools.length }} / {{ toolList.length }} 个工具</span>
          </div>

          <el-empty
            v-if="filteredTools.length === 0"
            :description="
              toolList.length === 0
                ? '暂未发现可用工具（请确认 MCP 服务已成功连接，或点击右上角「重连并拉取工具」）'
                : '未匹配到符合条件的工具'
            "
            :image-size="56"
          />

          <div v-else class="tool-list">
            <div v-for="tool in filteredTools" :key="tool.name" class="tool-card">
              <div class="tool-card-head">
                <div class="tool-card-title">
                  <span class="mono-chip">{{ tool.name }}</span>
                  <el-tag
                    v-if="tool.enabled === false"
                    size="small"
                    type="info"
                    effect="plain"
                  >
                    已禁用
                  </el-tag>
                  <el-tag size="small" type="info" effect="light">
                    {{ tool.params.length }} 个参数
                  </el-tag>
                </div>
                <el-button
                  size="small"
                  type="primary"
                  plain
                  @click="jumpToDebug(tool.name)"
                >
                  去调试
                </el-button>
              </div>

              <div class="tool-desc">
                {{ tool.description || '该工具未提供文字描述。' }}
              </div>

              <div v-if="tool.params.length > 0" class="param-table-wrap">
                <el-table :data="tool.params" size="small" border>
                  <el-table-column label="参数名" width="160">
                    <template #default="{ row }">
                      <code class="param-name">{{ row.name }}</code>
                      <span v-if="row.required" class="req-star" title="必填">*</span>
                    </template>
                  </el-table-column>
                  <el-table-column label="类型" width="120">
                    <template #default="{ row }">
                      <el-tag size="small" type="info" effect="plain">{{ row.type }}</el-tag>
                    </template>
                  </el-table-column>
                  <el-table-column label="默认值" width="110">
                    <template #default="{ row }">
                      <code v-if="row.defaultValue !== undefined" class="param-default">
                        {{ formatInlineVal(row.defaultValue) }}
                      </code>
                      <span v-else class="muted">-</span>
                    </template>
                  </el-table-column>
                  <el-table-column label="参数说明" min-width="200">
                    <template #default="{ row }">
                      <span>{{ row.description || '-' }}</span>
                      <div v-if="row.enumValues?.length" class="enum-hint">
                        可选值：<code>{{ row.enumValues.join(' | ') }}</code>
                      </div>
                    </template>
                  </el-table-column>
                </el-table>
              </div>
              <div v-else class="muted param-empty">无入参（调用时传入空对象 `{}`）</div>

              <details v-if="tool.inputSchema" class="schema-details">
                <summary>查看原始 inputSchema JSON</summary>
                <pre class="code-block">{{ JSON.stringify(tool.inputSchema, null, 2) }}</pre>
              </details>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 2: 在线调试台 (Playground) -->
        <el-tab-pane label="在线调试 (Playground)" name="debug">
          <div v-if="toolList.length === 0" class="mb-16">
            <el-alert
              type="info"
              :closable="false"
              show-icon
              title="当前未拉取到工具列表，你仍可手动输入工具名和 JSON 参数进行测试调用。"
            />
          </div>

          <el-form label-position="top">
            <el-form-item label="选择要调试的工具" required>
              <el-select
                v-model="selectedToolName"
                filterable
                allow-create
                default-first-option
                style="width: 100%"
                placeholder="选择工具或手动输入工具名称"
                @change="handleToolChange"
              >
                <el-option
                  v-for="t in toolList"
                  :key="t.name"
                  :label="t.name"
                  :value="t.name"
                >
                  <div class="tool-option-row">
                    <span class="mono-text">{{ t.name }}</span>
                    <span class="tool-option-desc">{{ t.description || '' }}</span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>

            <div v-if="selectedTool?.description" class="selected-tool-desc mb-12">
              {{ selectedTool.description }}
            </div>

            <div class="debug-mode-bar mb-12">
              <el-radio-group v-model="debugInputMode" size="small">
                <el-radio-button value="form" :disabled="!selectedTool || selectedTool.params.length === 0">
                  表单模式
                </el-radio-button>
                <el-radio-button value="json">JSON 模式</el-radio-button>
              </el-radio-group>
              <div>
                <el-button
                  v-if="selectedTool"
                  size="small"
                  plain
                  @click="fillSampleArgs"
                >
                  填充示例参数
                </el-button>
                <el-button
                  size="small"
                  type="primary"
                  :loading="callingTool"
                  :disabled="!selectedToolName.trim()"
                  @click="handleCallTool"
                >
                  执行调用
                </el-button>
              </div>
            </div>

            <!-- 表单模式 -->
            <div v-if="debugInputMode === 'form' && selectedTool && selectedTool.params.length > 0" class="debug-form-box mb-16">
              <el-form-item
                v-for="p in selectedTool.params"
                :key="p.name"
                :required="p.required"
              >
                <template #label>
                  <span class="param-form-label">
                    <code>{{ p.name }}</code>
                    <el-tag size="small" type="info" effect="plain">{{ p.type }}</el-tag>
                    <span v-if="p.description" class="param-form-desc">{{ p.description }}</span>
                  </span>
                </template>

                <el-select
                  v-if="p.enumValues && p.enumValues.length > 0"
                  v-model="debugFormValues[p.name]"
                  clearable
                  style="width: 100%"
                  placeholder="请选择"
                  @change="syncFormToJson"
                >
                  <el-option v-for="ev in p.enumValues" :key="String(ev)" :label="String(ev)" :value="ev" />
                </el-select>
                <el-switch
                  v-else-if="p.type === 'boolean'"
                  v-model="debugFormValues[p.name]"
                  @change="syncFormToJson"
                />
                <el-input-number
                  v-else-if="p.type === 'number' || p.type === 'integer'"
                  v-model="debugFormValues[p.name]"
                  style="width: 100%"
                  @change="syncFormToJson"
                />
                <el-input
                  v-else-if="p.type === 'object' || p.type === 'array'"
                  v-model="debugFormValues[p.name]"
                  type="textarea"
                  :rows="3"
                  class="mono-textarea"
                  :placeholder="p.type === 'array' ? 'JSON 数组，如 [1, 2]' : 'JSON 对象，如 {}'"
                  @input="syncFormToJson"
                />
                <el-input
                  v-else
                  v-model="debugFormValues[p.name]"
                  :placeholder="p.description || `请输入 ${p.name}`"
                  @input="syncFormToJson"
                />
              </el-form-item>
            </div>

            <!-- JSON 模式 -->
            <el-form-item v-else label="调用参数 JSON (arguments)">
              <el-input
                v-model="debugArgsJson"
                type="textarea"
                :rows="7"
                class="mono-textarea"
                placeholder="{}"
              />
            </el-form-item>
          </el-form>

          <!-- 调用结果面板 -->
          <div v-if="debugResult" class="result-panel">
            <div class="result-head">
              <div class="result-head-left">
                <el-tag :type="debugResult.ok ? 'success' : 'danger'" size="small" effect="light">
                  {{ debugResult.ok ? '调用成功' : '调用失败' }}
                </el-tag>
                <span class="muted">耗时 {{ debugResult.durationMs }} ms</span>
                <span class="muted">工具：<code>{{ debugResult.tool }}</code></span>
              </div>
              <div class="result-head-actions">
                <el-radio-group v-if="extractedTextContent" v-model="resultViewMode" size="small">
                  <el-radio-button value="text">文本预览</el-radio-button>
                  <el-radio-button value="raw">原始 JSON</el-radio-button>
                </el-radio-group>
                <el-button size="small" link type="primary" @click="copyDebugResult">
                  复制结果
                </el-button>
              </div>
            </div>

            <el-alert
              v-if="!debugResult.ok && debugResult.error"
              type="error"
              :closable="false"
              show-icon
              :title="debugResult.error"
              class="mt-8"
            />
            <pre
              v-else-if="extractedTextContent && resultViewMode === 'text'"
              class="code-block result-code"
            >{{ extractedTextContent }}</pre>
            <pre v-else class="code-block result-code">{{ formattedDebugResult }}</pre>
          </div>
        </el-tab-pane>

        <!-- Tab 3: 配置与能力 -->
        <el-tab-pane label="配置与能力" name="config">
          <el-descriptions :column="2" border size="small" class="mb-16">
            <el-descriptions-item label="Server 名称">
              <code>{{ activeServer?.name || '-' }}</code>
            </el-descriptions-item>
            <el-descriptions-item label="协议类型">
              {{ activeServer?.type || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="启用状态">
              {{ activeServer?.enabled === false ? '已禁用' : '已启用' }}
            </el-descriptions-item>
            <el-descriptions-item label="连接状态">
              {{ connectionStatusLabel }}
            </el-descriptions-item>
            <el-descriptions-item label="接入地址 / 命令" :span="2">
              <code>{{ endpointDisplay }}</code>
            </el-descriptions-item>
            <el-descriptions-item label="所属隔离分组" :span="2">
              <div v-if="belongingGroups.length > 0" class="tag-wrap">
                <el-tag v-for="g in belongingGroups" :key="g" size="small" type="warning" effect="light">
                  {{ g }}
                </el-tag>
              </div>
              <span v-else class="muted">暂未加入任何隔离分组</span>
            </el-descriptions-item>
          </el-descriptions>

          <div v-if="envEntries.length > 0" class="mb-16">
            <div class="sub-title">已配置环境变量 (env)</div>
            <el-table :data="envEntries" size="small" border>
              <el-table-column prop="key" label="变量名" width="220" />
              <el-table-column prop="maskedValue" label="值（敏感字段已脱敏）" />
            </el-table>
          </div>

          <div v-if="headerEntries.length > 0" class="mb-16">
            <div class="sub-title">已配置请求头 (headers)</div>
            <el-table :data="headerEntries" size="small" border>
              <el-table-column prop="key" label="Header 名" width="220" />
              <el-table-column prop="maskedValue" label="值（敏感字段已脱敏）" />
            </el-table>
          </div>

          <div v-if="promptList.length > 0" class="mb-16">
            <div class="sub-title">Prompts ({{ promptList.length }})</div>
            <div class="tag-wrap">
              <el-tag v-for="p in promptList" :key="p.name" size="small" type="info" effect="plain">
                {{ p.name }}{{ p.description ? ` — ${p.description}` : '' }}
              </el-tag>
            </div>
          </div>

          <div v-if="resourceList.length > 0">
            <div class="sub-title">Resources ({{ resourceList.length }})</div>
            <div class="tag-wrap">
              <el-tag v-for="r in resourceList" :key="r.uri || r.name" size="small" type="info" effect="plain">
                {{ r.name || r.uri }}
              </el-tag>
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { Refresh } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, reactive, ref, watch } from 'vue';
import { apiRequest } from '@/api/http';

export interface McpServerRow {
  name: string;
  type: string;
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  enabled: boolean;
  status?: string;
  error?: string;
  tools?: unknown[];
  prompts?: unknown[];
  resources?: unknown[];
}

interface ParsedToolParam {
  name: string;
  type: string;
  required: boolean;
  description: string;
  defaultValue?: unknown;
  enumValues?: unknown[];
}

interface ParsedToolItem {
  name: string;
  description: string;
  enabled: boolean;
  inputSchema?: Record<string, unknown>;
  params: ParsedToolParam[];
}

interface DebugCallResult {
  ok: boolean;
  server: string;
  tool: string;
  durationMs: number;
  result?: unknown;
  error?: string;
}

const props = defineProps<{
  modelValue: boolean;
  server: McpServerRow | null;
  groups: Array<{ id: string; name: string; servers: unknown[] }>;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'reloaded'): void;
}>();

const activeTab = ref<'tools' | 'debug' | 'config'>('tools');
const loadingDetail = ref(false);
const reloading = ref(false);
const detailRaw = ref<Record<string, unknown> | null>(null);
const toolKeyword = ref('');

const selectedToolName = ref('');
const debugInputMode = ref<'form' | 'json'>('form');
const debugFormValues = reactive<Record<string, unknown>>({});
const debugArgsJson = ref('{}');
const callingTool = ref(false);
const debugResult = ref<DebugCallResult | null>(null);
const resultViewMode = ref<'text' | 'raw'>('text');

function normalizeRawServer(raw: Record<string, unknown> | null, fallback: McpServerRow | null): McpServerRow | null {
  if (!raw && !fallback) return null;
  const s = raw ?? {};
  const cfg = (s.config && typeof s.config === 'object' ? s.config : s) as Record<string, unknown>;
  const url =
    typeof cfg.url === 'string'
      ? cfg.url
      : typeof s.url === 'string'
        ? s.url
        : fallback?.url;
  const command =
    typeof cfg.command === 'string'
      ? cfg.command
      : typeof s.command === 'string'
        ? s.command
        : fallback?.command;
  const args = Array.isArray(cfg.args)
    ? (cfg.args as string[])
    : Array.isArray(s.args)
      ? (s.args as string[])
      : fallback?.args ?? [];
  const env =
    cfg.env && typeof cfg.env === 'object'
      ? (cfg.env as Record<string, string>)
      : s.env && typeof s.env === 'object'
        ? (s.env as Record<string, string>)
        : fallback?.env;
  const headers =
    cfg.headers && typeof cfg.headers === 'object'
      ? (cfg.headers as Record<string, string>)
      : s.headers && typeof s.headers === 'object'
        ? (s.headers as Record<string, string>)
        : fallback?.headers;
  return {
    name: String(s.name ?? fallback?.name ?? ''),
    type: String(cfg.type ?? s.type ?? fallback?.type ?? (url ? 'streamable-http' : 'stdio')),
    url,
    command,
    args,
    env,
    headers,
    enabled: cfg.enabled !== false && s.enabled !== false && (fallback?.enabled ?? true),
    status: typeof s.status === 'string' ? s.status : fallback?.status,
    error: typeof s.error === 'string' ? s.error : fallback?.error,
    tools: Array.isArray(s.tools) ? s.tools : fallback?.tools ?? [],
    prompts: Array.isArray(s.prompts) ? s.prompts : fallback?.prompts ?? [],
    resources: Array.isArray(s.resources) ? s.resources : fallback?.resources ?? [],
  };
}

const activeServer = computed(() => normalizeRawServer(detailRaw.value, props.server));

const serverErrorText = computed(() => {
  const err = activeServer.value?.error;
  return typeof err === 'string' && err.trim() ? err.trim() : '';
});

const connectionStatusLabel = computed(() => {
  const status = (activeServer.value?.status ?? '').toLowerCase();
  if (status === 'connected' || status === 'online' || status === 'ready') return '已连接';
  if (status === 'connecting' || status === 'initializing') return '连接中';
  if (status === 'disconnected' || status === 'error' || status === 'failed') return '未连接';
  return activeServer.value?.enabled === false ? '已禁用' : '未知状态';
});

const connectionTagType = computed(() => {
  const status = (activeServer.value?.status ?? '').toLowerCase();
  if (status === 'connected' || status === 'online' || status === 'ready') return 'success';
  if (status === 'connecting' || status === 'initializing') return 'warning';
  if (status === 'disconnected' || status === 'error' || status === 'failed') return 'danger';
  return 'info';
});

const endpointDisplay = computed(() => {
  const s = activeServer.value;
  if (!s) return '-';
  if (s.url) return s.url;
  const cmd = [s.command, ...(s.args ?? [])].filter(Boolean).join(' ');
  return cmd || '-';
});

function parseSchemaParams(schema: unknown): ParsedToolParam[] {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return [];
  const obj = schema as Record<string, unknown>;
  const propsObj =
    obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
      ? (obj.properties as Record<string, Record<string, unknown>>)
      : {};
  const requiredSet = new Set(
    Array.isArray(obj.required) ? obj.required.map((r) => String(r)) : [],
  );

  return Object.entries(propsObj).map(([name, spec]) => {
    const rawType = spec?.type;
    const type = Array.isArray(rawType)
      ? rawType.map(String).join(' | ')
      : typeof rawType === 'string'
        ? rawType
        : 'any';
    return {
      name,
      type,
      required: requiredSet.has(name),
      description: typeof spec?.description === 'string' ? spec.description : '',
      defaultValue: spec?.default,
      enumValues: Array.isArray(spec?.enum) ? spec.enum : undefined,
    };
  });
}

const toolList = computed<ParsedToolItem[]>(() => {
  const rawTools = activeServer.value?.tools ?? [];
  return rawTools
    .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object')
    .map((t) => {
      const schema =
        t.inputSchema && typeof t.inputSchema === 'object'
          ? (t.inputSchema as Record<string, unknown>)
          : t.input_schema && typeof t.input_schema === 'object'
            ? (t.input_schema as Record<string, unknown>)
            : undefined;
      return {
        name: String(t.name ?? ''),
        description: typeof t.description === 'string' ? t.description : '',
        enabled: t.enabled !== false,
        inputSchema: schema,
        params: parseSchemaParams(schema),
      };
    })
    .filter((t) => Boolean(t.name));
});

const filteredTools = computed(() => {
  const q = toolKeyword.value.trim().toLowerCase();
  if (!q) return toolList.value;
  return toolList.value.filter(
    (t) =>
      t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q),
  );
});

const promptList = computed(() =>
  (activeServer.value?.prompts ?? [])
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
    .map((p) => ({
      name: String(p.name ?? ''),
      description: typeof p.description === 'string' ? p.description : '',
    }))
    .filter((p) => Boolean(p.name)),
);

const resourceList = computed(() =>
  (activeServer.value?.resources ?? [])
    .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object')
    .map((r) => ({
      name: typeof r.name === 'string' ? r.name : '',
      uri: typeof r.uri === 'string' ? r.uri : '',
    }))
    .filter((r) => Boolean(r.name || r.uri)),
);

const belongingGroups = computed(() => {
  const name = activeServer.value?.name;
  if (!name) return [];
  return props.groups
    .filter((g) =>
      (g.servers ?? []).some((s) =>
        typeof s === 'string' ? s === name : (s as Record<string, unknown>)?.name === name,
      ),
    )
    .map((g) => g.name || g.id);
});

function maskSensitive(key: string, val: string): string {
  if (/(token|secret|password|passwd|apikey|api_key|auth|credential)/i.test(key)) {
    if (val.length <= 8) return '****';
    return `${val.slice(0, 4)}****${val.slice(-4)}`;
  }
  return val;
}

const envEntries = computed(() =>
  Object.entries(activeServer.value?.env ?? {}).map(([key, value]) => ({
    key,
    maskedValue: maskSensitive(key, String(value)),
  })),
);

const headerEntries = computed(() =>
  Object.entries(activeServer.value?.headers ?? {}).map(([key, value]) => ({
    key,
    maskedValue: maskSensitive(key, String(value)),
  })),
);

const selectedTool = computed(
  () => toolList.value.find((t) => t.name === selectedToolName.value) ?? null,
);

function formatInlineVal(val: unknown): string {
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function resetDebugFormForTool(tool: ParsedToolItem | null) {
  for (const k of Object.keys(debugFormValues)) {
    delete debugFormValues[k];
  }
  if (!tool || tool.params.length === 0) {
    debugInputMode.value = 'json';
    debugArgsJson.value = '{}';
    return;
  }
  debugInputMode.value = 'form';
  const initialObj: Record<string, unknown> = {};
  for (const p of tool.params) {
    if (p.defaultValue !== undefined) {
      debugFormValues[p.name] =
        p.type === 'object' || p.type === 'array'
          ? JSON.stringify(p.defaultValue, null, 2)
          : p.defaultValue;
      initialObj[p.name] = p.defaultValue;
    } else if (p.type === 'boolean') {
      debugFormValues[p.name] = false;
    } else if (p.type === 'number' || p.type === 'integer') {
      debugFormValues[p.name] = undefined;
    } else {
      debugFormValues[p.name] = '';
    }
  }
  debugArgsJson.value = JSON.stringify(initialObj, null, 2);
}

function handleToolChange() {
  debugResult.value = null;
  resetDebugFormForTool(selectedTool.value);
}

function jumpToDebug(toolName: string) {
  selectedToolName.value = toolName;
  activeTab.value = 'debug';
  handleToolChange();
}

function buildArgsFromForm(): Record<string, unknown> {
  const tool = selectedTool.value;
  if (!tool) return {};
  const out: Record<string, unknown> = {};
  for (const p of tool.params) {
    const val = debugFormValues[p.name];
    if (val === undefined || val === null || val === '') continue;
    if (p.type === 'object' || p.type === 'array') {
      if (typeof val === 'string') {
        out[p.name] = JSON.parse(val);
      } else {
        out[p.name] = val;
      }
    } else {
      out[p.name] = val;
    }
  }
  return out;
}

function syncFormToJson() {
  try {
    debugArgsJson.value = JSON.stringify(buildArgsFromForm(), null, 2);
  } catch {
    // 用户正在输入半截 JSON 时暂不覆盖
  }
}

function fillSampleArgs() {
  const tool = selectedTool.value;
  if (!tool) return;
  const sample: Record<string, unknown> = {};
  for (const p of tool.params) {
    if (p.defaultValue !== undefined) {
      sample[p.name] = p.defaultValue;
    } else if (p.enumValues && p.enumValues.length > 0) {
      sample[p.name] = p.enumValues[0];
    } else if (p.type === 'boolean') {
      sample[p.name] = true;
    } else if (p.type === 'number' || p.type === 'integer') {
      sample[p.name] = 1;
    } else if (p.type === 'array') {
      sample[p.name] = [];
    } else if (p.type === 'object') {
      sample[p.name] = {};
    } else {
      sample[p.name] = '';
    }
    debugFormValues[p.name] =
      p.type === 'object' || p.type === 'array'
        ? JSON.stringify(sample[p.name], null, 2)
        : sample[p.name];
  }
  debugArgsJson.value = JSON.stringify(sample, null, 2);
}

async function handleCallTool() {
  const serverName = activeServer.value?.name;
  const toolName = selectedToolName.value.trim();
  if (!serverName || !toolName) {
    ElMessage.warning('请先选择或输入工具名称');
    return;
  }

  let args: Record<string, unknown> = {};
  try {
    if (debugInputMode.value === 'form' && selectedTool.value && selectedTool.value.params.length > 0) {
      args = buildArgsFromForm();
      debugArgsJson.value = JSON.stringify(args, null, 2);
    } else if (debugArgsJson.value.trim()) {
      const parsed = JSON.parse(debugArgsJson.value) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        ElMessage.error('调用参数必须是一个 JSON 对象');
        return;
      }
      args = parsed as Record<string, unknown>;
    }
  } catch {
    ElMessage.error('参数 JSON 格式不合法，请检查后重试');
    return;
  }

  callingTool.value = true;
  debugResult.value = null;
  try {
    const res = await apiRequest<DebugCallResult>(
      `/api/platform/mcp/servers/${encodeURIComponent(serverName)}/tools/call`,
      {
        method: 'POST',
        body: { toolName, arguments: args },
      },
    );
    debugResult.value = res;
    resultViewMode.value = extractedTextContent.value ? 'text' : 'raw';
  } catch (err) {
    debugResult.value = {
      ok: false,
      server: serverName,
      tool: toolName,
      durationMs: 0,
      error: err instanceof Error ? err.message : '调用失败',
    };
  } finally {
    callingTool.value = false;
  }
}

const extractedTextContent = computed(() => {
  const raw = debugResult.value?.result;
  if (!raw || typeof raw !== 'object') return '';
  const obj = raw as Record<string, unknown>;
  const inner =
    obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : obj;
  const content = Array.isArray(inner.content) ? inner.content : [];
  const texts = content
    .filter((c): c is Record<string, unknown> => Boolean(c) && typeof c === 'object')
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean);
  return texts.join('\n\n');
});

const formattedDebugResult = computed(() => {
  if (!debugResult.value) return '';
  try {
    return JSON.stringify(debugResult.value.result ?? debugResult.value, null, 2);
  } catch {
    return String(debugResult.value.result ?? '');
  }
});

async function copyDebugResult() {
  const text =
    extractedTextContent.value && resultViewMode.value === 'text'
      ? extractedTextContent.value
      : formattedDebugResult.value;
  await navigator.clipboard.writeText(text);
  ElMessage.success('调用结果已复制到剪贴板');
}

async function fetchDetail() {
  const name = props.server?.name;
  if (!name) return;
  loadingDetail.value = true;
  try {
    detailRaw.value = await apiRequest<Record<string, unknown>>(
      `/api/platform/mcp/servers/${encodeURIComponent(name)}`,
    );
    if (!selectedToolName.value && toolList.value.length > 0) {
      selectedToolName.value = toolList.value[0].name;
      resetDebugFormForTool(toolList.value[0]);
    }
  } catch {
    detailRaw.value = null;
  } finally {
    loadingDetail.value = false;
  }
}

async function handleReload() {
  const name = props.server?.name;
  if (!name) return;
  reloading.value = true;
  try {
    await apiRequest(`/api/platform/mcp/servers/${encodeURIComponent(name)}/reload`, {
      method: 'POST',
    });
    ElMessage.success(`已触发 "${name}" 重连并刷新工具列表`);
    await fetchDetail();
    emit('reloaded');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '重连失败');
  } finally {
    reloading.value = false;
  }
}

watch(
  () => [props.modelValue, props.server?.name] as const,
  ([visible, name]) => {
    if (visible && name) {
      detailRaw.value = null;
      toolKeyword.value = '';
      selectedToolName.value = '';
      debugResult.value = null;
      activeTab.value = 'tools';
      fetchDetail();
    }
  },
);
</script>

<style scoped>
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding-right: 12px;
}

.drawer-head-left,
.drawer-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.drawer-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
}

.inspector-body {
  padding: 0 2px;
}

.meta-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  background: var(--bg-subtle, #f8fafc);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm, 6px);
}

.meta-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.meta-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.meta-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  color: var(--text-primary);
  word-break: break-all;
}

.meta-stats {
  display: flex;
  gap: 10px;
  flex-shrink: 0;
}

.stat-pill {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 58px;
  padding: 6px 10px;
  background: var(--bg-surface, #fff);
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
}

.stat-num {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.1;
}

.stat-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.tools-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.tool-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tool-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm, 6px);
  padding: 12px 14px;
  background: var(--bg-surface, #fff);
}

.tool-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.tool-card-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tool-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  margin-bottom: 10px;
  line-height: 1.5;
}

.param-table-wrap {
  margin-top: 6px;
}

.param-name {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  color: var(--text-primary);
}

.param-default {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.req-star {
  color: #ef4444;
  margin-left: 3px;
  font-weight: 600;
}

.enum-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
}

.param-empty {
  font-size: 12px;
}

.schema-details {
  margin-top: 8px;
  font-size: 12px;
  color: var(--text-muted);
}

.schema-details summary {
  cursor: pointer;
  user-select: none;
}

.code-block {
  margin: 8px 0 0;
  padding: 10px 12px;
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.tool-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mono-text {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
}

.tool-option-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 340px;
}

.selected-tool-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  padding: 8px 12px;
  background: var(--bg-subtle, #f8fafc);
  border-radius: 6px;
  line-height: 1.5;
}

.debug-mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.debug-form-box {
  padding: 12px 14px 4px;
  background: var(--bg-subtle, #f8fafc);
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
}

.param-form-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.param-form-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  font-weight: 400;
}

.result-panel {
  margin-top: 14px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  padding: 12px;
  background: var(--bg-subtle, #f8fafc);
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.result-head-left,
.result-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.result-code {
  max-height: 360px;
  overflow-y: auto;
}

.sub-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: 8px;
}

.tag-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.muted {
  color: var(--text-muted);
  font-size: 12px;
}

.mb-12 {
  margin-bottom: 12px;
}

.mb-16 {
  margin-bottom: 16px;
}

.mt-8 {
  margin-top: 8px;
}
</style>
