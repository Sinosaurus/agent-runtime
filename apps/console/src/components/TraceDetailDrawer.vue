<template>
  <el-drawer
    :model-value="modelValue"
    size="90%"
    :with-header="false"
    destroy-on-close
    class="trace-detail-drawer"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div v-if="trace" class="td-root">
      <!-- Top Header -->
      <div class="td-header">
        <div class="td-header-main">
          <div class="td-title-row">
            <span class="status-pill" :class="`st-${trace.status || 'completed'}`">
              <i class="status-pill-dot" />
              {{ statusLabel(trace.status) }}
            </span>
            <h2 class="td-title" :title="trace.name || trace.id">{{ trace.name || trace.id }}</h2>
            <button class="id-copy-btn" title="复制完整 Trace ID" @click="copyText(trace.id, 'Trace ID')">
              <span class="mono">{{ shortId(trace.id, 14) }}</span>
              <el-icon><CopyDocument /></el-icon>
            </button>
          </div>

          <div class="td-header-actions">
            <el-segmented v-model="leftMode" :options="leftModeOptions" size="small" />
            <el-button size="small" plain @click="copyText(JSON.stringify(trace, null, 2), 'Trace JSON')">
              <el-icon style="margin-right: 4px"><DocumentCopy /></el-icon>
              复制 JSON
            </el-button>
            <button class="close-drawer-btn" title="关闭" @click="emit('update:modelValue', false)">
              <el-icon :size="16"><Close /></el-icon>
            </button>
          </div>
        </div>

        <!-- Structured Summary & Context Bar -->
        <div class="td-meta-bar">
          <div class="td-metrics-group">
            <span class="metric-chip">
              <span class="meta-k">耗时</span>
              <strong class="meta-v mono">{{ formatDuration(trace.latencyMs) }}</strong>
            </span>
            <span v-if="trace.model" class="metric-chip">
              <span class="meta-k">模型</span>
              <strong class="meta-v mono">{{ trace.model }}</strong>
            </span>
            <span class="metric-chip">
              <span class="meta-k">Tokens</span>
              <strong class="meta-v mono">
                {{ formatNum(trace.usage?.promptTokens) }} → {{ formatNum(trace.usage?.completionTokens) }}
                <span class="meta-dim">({{ formatNum(trace.usage?.totalTokens) }})</span>
              </strong>
            </span>
            <span v-if="trace.usage?.cacheReadTokens" class="metric-chip chip-cache">
              <span class="meta-k">Cache Hit</span>
              <strong class="meta-v mono">{{ formatNum(trace.usage.cacheReadTokens) }}</strong>
            </span>
            <span v-if="trace.totalCostUsd != null" class="metric-chip">
              <span class="meta-k">费用</span>
              <strong class="meta-v mono">${{ Number(trace.totalCostUsd).toFixed(5) }}</strong>
            </span>
            <span v-if="trace.numTurns != null" class="metric-chip">
              <span class="meta-k">轮次</span>
              <strong class="meta-v mono">{{ trace.numTurns }}</strong>
            </span>
          </div>

          <div class="td-context-group">
            <span v-if="trace.userId" class="context-chip">
              <span class="meta-k">User</span>
              <strong class="meta-v mono">{{ trace.userId }}</strong>
            </span>
            <button
              v-if="trace.sessionId"
              class="context-chip clickable-chip"
              title="点击复制 Session ID"
              @click="copyText(trace.sessionId, 'Session ID')"
            >
              <span class="meta-k">Session</span>
              <strong class="meta-v mono">{{ shortId(trace.sessionId, 16) }}</strong>
            </button>
            <span v-for="tag in trace.tags || []" :key="tag" class="tag-pill">{{ tag }}</span>
          </div>
        </div>
      </div>

      <!-- Split Workspace: Left Tree / Gantt Timeline + Resizer + Right Inspector -->
      <div ref="bodyRef" class="td-body" :class="{ 'is-resizing': isResizing }">
        <!-- Left Pane -->
        <div class="td-left" :style="{ width: `${leftWidthPct}%` }">
          <div class="td-pane-bar">
            <div class="pane-title-wrap">
              <span class="pane-title">{{ leftMode === 'tree' ? '调用树' : '执行时间轴' }}</span>
              <span class="pane-count">{{ flatNodes.length }}</span>
              <button
                v-if="leftMode === 'tree' && hasExpandableNodes"
                class="pane-action-btn"
                @click="toggleExpandAll"
              >
                {{ collapsedIds.size > 0 ? '全部展开' : '全部折叠' }}
              </button>
            </div>
            <div class="pane-legend">
              <span class="legend-item"><i class="dot dot-AGENT" />Agent</span>
              <span class="legend-item"><i class="dot dot-GENERATION" />LLM</span>
              <span class="legend-item"><i class="dot dot-TOOL" />Tool</span>
              <span class="legend-item"><i class="dot dot-EVENT" />HITL</span>
            </div>
          </div>

          <!-- MODE 1: Tree View (Focused on hierarchy & per-node metrics) -->
          <div v-if="leftMode === 'tree'" class="tree-scroll">
            <div
              v-for="node in visibleNodes"
              :key="node.id"
              class="tree-row"
              :class="{
                selected: selectedNodeId === node.id,
                'is-error': node.status === 'ERROR' || node.level === 'ERROR',
              }"
              @click="selectedNodeId = node.id"
            >
              <div class="tree-row-inner" :style="{ paddingLeft: `${node.depth * 20 + 12}px` }">
                <!-- Ancestor vertical guide lines -->
                <span
                  v-for="d in node.depth"
                  :key="d"
                  class="tree-v-line"
                  :style="{ left: `${(d - 1) * 20 + 20}px` }"
                />
                <!-- Horizontal branch connector -->
                <span
                  v-if="node.depth > 0"
                  class="tree-h-line"
                  :style="{ left: `${(node.depth - 1) * 20 + 20}px` }"
                />

                <button
                  v-if="node.hasChildren"
                  class="collapse-btn"
                  @click.stop="toggleCollapse(node.id)"
                >
                  <el-icon :size="12">
                    <ArrowRight v-if="collapsedIds.has(node.id)" />
                    <ArrowDown v-else />
                  </el-icon>
                </button>
                <span v-else class="leaf-dot-wrap">
                  <i class="leaf-dot" :class="`dot-${node.type}`" />
                </span>

                <span class="type-badge" :class="`tb-${node.type}`">
                  {{ shortTypeLabel(node.type) }}
                </span>

                <span class="node-name" :title="node.name">{{ node.name }}</span>

                <span v-if="node.status === 'ERROR' || node.level === 'ERROR'" class="err-dot" title="执行异常" />

                <span class="node-metrics">
                  <span v-if="node.totalTokens > 0" class="node-tok-pill">
                    {{ formatCompact(node.totalTokens) }} tok
                  </span>
                  <span class="node-lat-pill">{{ formatDuration(node.latencyMs) }}</span>
                </span>
              </div>
            </div>
          </div>

          <!-- MODE 2: Gantt Timeline View (Two-column waterfall with time grid) -->
          <div v-else class="gantt-wrap">
            <div class="gantt-head">
              <div class="gantt-col-name">Span 节点</div>
              <div class="gantt-col-axis">
                <span class="axis-tick tick-0">0ms</span>
                <span class="axis-tick tick-25">{{ formatDuration(totalTimelineMs * 0.25) }}</span>
                <span class="axis-tick tick-50">{{ formatDuration(totalTimelineMs * 0.5) }}</span>
                <span class="axis-tick tick-75">{{ formatDuration(totalTimelineMs * 0.75) }}</span>
                <span class="axis-tick tick-100">{{ formatDuration(totalTimelineMs) }}</span>
              </div>
            </div>

            <div class="gantt-scroll">
              <div
                v-for="node in visibleNodes"
                :key="node.id"
                class="gantt-row"
                :class="{
                  selected: selectedNodeId === node.id,
                  'is-error': node.status === 'ERROR' || node.level === 'ERROR',
                }"
                :title="`${node.name}\n起始偏移: +${formatDuration(node.offsetMs)} · 耗时: ${formatDuration(node.latencyMs)}`"
                @click="selectedNodeId = node.id"
              >
                <div class="gantt-cell-name" :style="{ paddingLeft: `${node.depth * 14 + 12}px` }">
                  <button
                    v-if="node.hasChildren"
                    class="collapse-btn"
                    @click.stop="toggleCollapse(node.id)"
                  >
                    <el-icon :size="11">
                      <ArrowRight v-if="collapsedIds.has(node.id)" />
                      <ArrowDown v-else />
                    </el-icon>
                  </button>
                  <span v-else class="gantt-indent-spacer" />

                  <span class="type-badge xs" :class="`tb-${node.type}`">
                    {{ shortTypeLabel(node.type) }}
                  </span>
                  <span class="gantt-node-name">{{ node.name }}</span>
                </div>

                <div class="gantt-cell-track">
                  <span class="grid-line gl-25" />
                  <span class="grid-line gl-50" />
                  <span class="grid-line gl-75" />

                  <div
                    class="gantt-bar"
                    :class="`wb-${node.type} ${node.status === 'ERROR' ? 'wb-ERROR' : ''}`"
                    :style="{
                      left: `${node.offsetPct}%`,
                      width: `${node.widthPct}%`,
                    }"
                  >
                    <span v-if="node.widthPct >= 22" class="gantt-bar-inner-label">
                      {{ formatDuration(node.latencyMs) }}
                    </span>
                  </div>

                  <span
                    v-if="node.widthPct < 22"
                    class="gantt-bar-outer-label"
                    :class="node.offsetPct + node.widthPct > 76 ? 'align-left' : 'align-right'"
                    :style="
                      node.offsetPct + node.widthPct > 76
                        ? { right: `${100 - node.offsetPct + 1.5}%` }
                        : { left: `${node.offsetPct + node.widthPct + 1.5}%` }
                    "
                  >
                    {{ formatDuration(node.latencyMs) }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Draggable Splitter -->
        <div
          class="td-resizer"
          :class="{ active: isResizing }"
          title="左右拖拽调整宽度，双击恢复默认比例"
          @pointerdown="startResize"
          @dblclick="resetSplitWidth"
        >
          <span class="td-resizer-grip" />
        </div>

        <!-- Right Pane: Observation / Trace Inspector -->
        <div class="td-right">
          <template v-if="selectedNode">
            <div class="inspector-head">
              <div class="inspector-title-row">
                <span class="type-badge lg" :class="`tb-${selectedNode.type}`">
                  {{ selectedNode.type }}
                </span>
                <h3 class="inspector-title" :title="selectedNode.name">{{ selectedNode.name }}</h3>
                <span v-if="selectedNode.status === 'ERROR'" class="status-pill st-failed">ERROR</span>
                <span v-else-if="selectedNode.level === 'WARNING'" class="status-pill st-aborted">WARN</span>
                <span v-else class="status-pill st-completed">OK</span>
                <span v-if="selectedNodeSharePct" class="share-pill">
                  占总耗时 {{ selectedNodeSharePct }}
                </span>
              </div>

              <div class="inspector-sub-meta">
                <span class="sub-meta-item">
                  <span class="sub-meta-k">耗时</span>
                  <strong class="mono">{{ formatDuration(selectedNode.latencyMs) }}</strong>
                </span>
                <span class="sub-meta-item">
                  <span class="sub-meta-k">起点偏移</span>
                  <span class="mono">+{{ formatDuration(selectedNode.offsetMs) }}</span>
                </span>
                <span class="sub-meta-item">
                  <span class="sub-meta-k">开始</span>
                  <span class="mono">{{ formatTime(selectedNode.startTime) }}</span>
                </span>
                <span v-if="selectedNode.endTime" class="sub-meta-item">
                  <span class="sub-meta-k">结束</span>
                  <span class="mono">{{ formatTime(selectedNode.endTime) }}</span>
                </span>
                <span v-if="selectedNode.model" class="sub-meta-item">
                  <span class="sub-meta-k">模型</span>
                  <code class="inline-code">{{ selectedNode.model }}</code>
                </span>
                <span v-if="selectedNode.usage.totalTokens > 0" class="sub-meta-item">
                  <span class="sub-meta-k">Tokens</span>
                  <span class="mono">
                    {{ formatNum(selectedNode.usage.promptTokens) }} in /
                    {{ formatNum(selectedNode.usage.completionTokens) }} out
                    <template v-if="selectedNode.usage.cacheReadTokens > 0">
                      · cache {{ formatNum(selectedNode.usage.cacheReadTokens) }}
                    </template>
                  </span>
                </span>
                <span v-if="selectedNode.totalCostUsd != null" class="sub-meta-item">
                  <span class="sub-meta-k">费用</span>
                  <strong class="mono">${{ Number(selectedNode.totalCostUsd).toFixed(5) }}</strong>
                </span>
              </div>

              <el-alert
                v-if="selectedNode.statusMessage"
                type="error"
                :closable="false"
                show-icon
                :title="selectedNode.statusMessage"
                style="margin-top: 10px"
              />
            </div>

            <div class="inspector-tabs">
              <el-tabs v-model="inspectorTab">
                <el-tab-pane label="Preview 预览" name="preview">
                  <div class="io-stack">
                    <!-- Input Section -->
                    <div class="io-card">
                      <div class="io-card-head">
                        <span class="io-label">
                          <i class="io-dot io-dot-in" />
                          Input
                        </span>
                        <el-button
                          v-if="selectedNode.input != null"
                          link
                          size="small"
                          @click="copyText(formatAnyText(selectedNode.input), 'Input')"
                        >
                          <el-icon style="margin-right: 3px"><CopyDocument /></el-icon>
                          复制
                        </el-button>
                      </div>
                      <div class="io-card-body">
                        <div v-if="selectedNode.input == null" class="empty-val">无输入数据</div>
                        <div v-else-if="extractSimplePrompt(selectedNode.input)" class="prompt-preview-box">
                          <div class="prompt-preview-label">Prompt</div>
                          <div class="prompt-preview-text">{{ extractSimplePrompt(selectedNode.input) }}</div>
                        </div>
                        <template v-else-if="isContentBlockArray(selectedNode.input)">
                          <div
                            v-for="(blk, idx) in selectedNode.input"
                            :key="idx"
                            class="content-block"
                            :class="`cb-${blk.type || 'other'}`"
                          >
                            <div class="cb-head">
                              <span>{{ blockTitle(blk) }}</span>
                            </div>
                            <div v-if="blk.type === 'text'" class="cb-prose">{{ formatBlockContent(blk) }}</div>
                            <pre v-else class="cb-pre">{{ formatBlockContent(blk) }}</pre>
                          </div>
                        </template>
                        <pre v-else class="io-pre">{{ formatAnyText(selectedNode.input) }}</pre>
                      </div>
                    </div>

                    <!-- Output Section -->
                    <div class="io-card">
                      <div class="io-card-head">
                        <span class="io-label">
                          <i class="io-dot io-dot-out" />
                          Output
                        </span>
                        <el-button
                          v-if="selectedNode.output != null"
                          link
                          size="small"
                          @click="copyText(formatAnyText(selectedNode.output), 'Output')"
                        >
                          <el-icon style="margin-right: 3px"><CopyDocument /></el-icon>
                          复制
                        </el-button>
                      </div>
                      <div class="io-card-body">
                        <div v-if="selectedNode.output == null" class="empty-val">无输出数据</div>
                        <template v-else-if="isContentBlockArray(selectedNode.output)">
                          <div
                            v-for="(blk, idx) in selectedNode.output"
                            :key="idx"
                            class="content-block"
                            :class="`cb-${blk.type || 'other'}`"
                          >
                            <div class="cb-head">
                              <span>{{ blockTitle(blk) }}</span>
                              <button
                                class="cb-copy-btn"
                                title="复制此块内容"
                                @click="copyText(formatBlockContent(blk), blockTitle(blk))"
                              >
                                复制
                              </button>
                            </div>
                            <div v-if="blk.type === 'text'" class="cb-prose">{{ formatBlockContent(blk) }}</div>
                            <pre v-else class="cb-pre">{{ formatBlockContent(blk) }}</pre>
                          </div>
                        </template>
                        <pre v-else class="io-pre">{{ formatAnyText(selectedNode.output) }}</pre>
                      </div>
                    </div>

                    <!-- Metadata Quick View -->
                    <div v-if="metadataEntries.length > 0" class="io-card">
                      <div class="io-card-head">
                        <span class="io-label">
                          <i class="io-dot io-dot-meta" />
                          Metadata
                        </span>
                        <span class="meta-count-hint">{{ metadataEntries.length }} 项</span>
                      </div>
                      <div class="meta-kv-grid">
                        <div v-for="[k, v] in metadataEntries" :key="k" class="meta-kv-row">
                          <span class="meta-kv-key">{{ k }}</span>
                          <span
                            class="meta-kv-val"
                            title="点击复制"
                            @click="copyText(formatMetaVal(v), k)"
                          >
                            {{ formatMetaVal(v) }}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </el-tab-pane>

                <el-tab-pane label="Raw JSON" name="json">
                  <div class="raw-json-wrap">
                    <div class="raw-json-bar">
                      <el-button
                        size="small"
                        plain
                        @click="copyText(JSON.stringify(selectedNode.raw, null, 2), '节点 JSON')"
                      >
                        <el-icon style="margin-right: 4px"><CopyDocument /></el-icon>
                        复制节点 JSON
                      </el-button>
                    </div>
                    <pre class="json-code-box">{{ JSON.stringify(selectedNode.raw, null, 2) }}</pre>
                  </div>
                </el-tab-pane>
              </el-tabs>
            </div>
          </template>
        </div>
      </div>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { ArrowDown, ArrowRight, Close, CopyDocument, DocumentCopy } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

export interface UsageInfo {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface TraceObservation {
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
  usage: UsageInfo;
  totalCostUsd: number | null;
}

export interface TraceDetail {
  id: string;
  name: string;
  userId: string | null;
  sessionId: string | null;
  tenantId: string | null;
  agentId: string | null;
  runId: string | null;
  mode: string | null;
  model: string | null;
  status: string;
  level: string;
  statusMessage: string | null;
  tags: string[];
  input: unknown;
  output: unknown;
  metadata: Record<string, unknown>;
  usage: UsageInfo;
  totalCostUsd: number | null;
  numTurns: number | null;
  latencyMs: number | null;
  latency: number | null;
  timestamp: string | null;
  endTime: string | null;
  observations: TraceObservation[];
}

interface TreeNodeView {
  id: string;
  parentId: string | null;
  depth: number;
  hasChildren: boolean;
  name: string;
  type: string;
  status: string;
  level: string;
  statusMessage: string | null;
  model: string | null;
  startTime: string;
  endTime: string | null;
  latencyMs: number | null;
  offsetMs: number;
  input: unknown;
  output: unknown;
  metadata: Record<string, unknown>;
  usage: UsageInfo;
  totalTokens: number;
  totalCostUsd: number | null;
  offsetPct: number;
  widthPct: number;
  raw: unknown;
}

const props = defineProps<{
  modelValue: boolean;
  trace: TraceDetail | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

const leftMode = ref<'tree' | 'timeline'>('tree');
const leftModeOptions = [
  { label: '调用树', value: 'tree' },
  { label: '时间轴', value: 'timeline' },
];
const inspectorTab = ref<'preview' | 'json'>('preview');
const selectedNodeId = ref<string>('');
const collapsedIds = ref<Set<string>>(new Set());

const SPLIT_STORAGE_KEY = 'agent-console:trace-split-pct';
const DEFAULT_SPLIT_PCT = 44;
const MIN_SPLIT_PCT = 24;
const MAX_SPLIT_PCT = 72;

function loadInitialSplitPct(): number {
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
    const parsed = raw ? Number(raw) : Number.NaN;
    if (Number.isFinite(parsed)) {
      return Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, parsed));
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_SPLIT_PCT;
}

const bodyRef = ref<HTMLElement | null>(null);
const leftWidthPct = ref<number>(loadInitialSplitPct());
const isResizing = ref(false);

function onResizeMove(e: PointerEvent) {
  if (!isResizing.value || !bodyRef.value) return;
  const rect = bodyRef.value.getBoundingClientRect();
  if (rect.width <= 0) return;
  const rawPct = ((e.clientX - rect.left) / rect.width) * 100;
  leftWidthPct.value = Math.round(Math.min(MAX_SPLIT_PCT, Math.max(MIN_SPLIT_PCT, rawPct)) * 10) / 10;
}

function stopResize() {
  if (!isResizing.value) return;
  isResizing.value = false;
  window.removeEventListener('pointermove', onResizeMove);
  window.removeEventListener('pointerup', stopResize);
  window.removeEventListener('pointercancel', stopResize);
  try {
    window.localStorage.setItem(SPLIT_STORAGE_KEY, String(leftWidthPct.value));
  } catch {
    // ignore storage errors
  }
}

function startResize(e: PointerEvent) {
  e.preventDefault();
  isResizing.value = true;
  window.addEventListener('pointermove', onResizeMove);
  window.addEventListener('pointerup', stopResize);
  window.addEventListener('pointercancel', stopResize);
}

function resetSplitWidth() {
  leftWidthPct.value = DEFAULT_SPLIT_PCT;
  try {
    window.localStorage.setItem(SPLIT_STORAGE_KEY, String(DEFAULT_SPLIT_PCT));
  } catch {
    // ignore storage errors
  }
}

onBeforeUnmount(stopResize);

const TRACE_ROOT_ID = '__trace_root__';

const sortByStart = (a: TraceObservation, b: TraceObservation) =>
  Date.parse(a.startTime) - Date.parse(b.startTime);

const timelineBounds = computed(() => {
  const t = props.trace;
  if (!t) return { baseStart: 0, totalSpanMs: 1 };

  const observations = Array.isArray(t.observations) ? t.observations : [];
  const allStarts: number[] = [];
  const allEnds: number[] = [];

  if (t.timestamp) {
    const ms = Date.parse(t.timestamp);
    if (Number.isFinite(ms)) allStarts.push(ms);
  }
  if (t.endTime) {
    const ms = Date.parse(t.endTime);
    if (Number.isFinite(ms)) allEnds.push(ms);
  }
  for (const o of observations) {
    const s = Date.parse(o.startTime);
    if (Number.isFinite(s)) allStarts.push(s);
    const e = o.endTime ? Date.parse(o.endTime) : s + (o.latencyMs ?? 0);
    if (Number.isFinite(e)) allEnds.push(e);
  }

  const baseStart = allStarts.length > 0 ? Math.min(...allStarts) : Date.now();
  const baseEnd = allEnds.length > 0 ? Math.max(...allEnds) : baseStart + Math.max(t.latencyMs ?? 1, 1);
  const totalSpanMs = Math.max(baseEnd - baseStart, t.latencyMs ?? 1, 1);
  return { baseStart, totalSpanMs };
});

const totalTimelineMs = computed(() => timelineBounds.value.totalSpanMs);

const flatNodes = computed<TreeNodeView[]>(() => {
  const t = props.trace;
  if (!t) return [];

  const observations = Array.isArray(t.observations) ? t.observations : [];
  const { baseStart, totalSpanMs } = timelineBounds.value;

  const calcBar = (startIso: string | null, endIso: string | null, latMs: number | null) => {
    const s = startIso ? Date.parse(startIso) : baseStart;
    const startMs = Number.isFinite(s) ? s : baseStart;
    const e = endIso ? Date.parse(endIso) : startMs + (latMs ?? 0);
    const endMs = Number.isFinite(e) ? Math.max(e, startMs) : startMs;
    const offsetMs = Math.max(0, startMs - baseStart);
    const offsetPct = Math.max(0, Math.min(98, (offsetMs / totalSpanMs) * 100));
    const widthPct = Math.max(2, Math.min(100 - offsetPct, ((endMs - startMs) / totalSpanMs) * 100));
    return { offsetMs, offsetPct, widthPct };
  };

  const obsById = new Map<string, TraceObservation>();
  for (const o of observations) obsById.set(o.id, o);

  const childrenMap = new Map<string, TraceObservation[]>();
  const topLevelObs: TraceObservation[] = [];

  for (const o of observations) {
    if (o.parentObservationId && obsById.has(o.parentObservationId) && o.parentObservationId !== o.id) {
      const list = childrenMap.get(o.parentObservationId) ?? [];
      list.push(o);
      childrenMap.set(o.parentObservationId, list);
    } else {
      topLevelObs.push(o);
    }
  }

  topLevelObs.sort(sortByStart);
  for (const list of childrenMap.values()) list.sort(sortByStart);

  const singleRoot =
    topLevelObs.length === 1 && topLevelObs[0].type === 'AGENT' && topLevelObs[0].name === t.name
      ? topLevelObs[0]
      : null;

  const result: TreeNodeView[] = [];

  const walkObs = (obs: TraceObservation, depth: number, parentId: string | null) => {
    const kids = childrenMap.get(obs.id) ?? [];
    const bar = calcBar(obs.startTime, obs.endTime, obs.latencyMs);
    result.push({
      id: obs.id,
      parentId,
      depth,
      hasChildren: kids.length > 0,
      name: obs.name,
      type: obs.type || 'SPAN',
      status: obs.status || 'OK',
      level: obs.level || 'DEFAULT',
      statusMessage: obs.statusMessage,
      model: obs.model,
      startTime: obs.startTime,
      endTime: obs.endTime,
      latencyMs: obs.latencyMs,
      offsetMs: bar.offsetMs,
      input: obs.input,
      output: obs.output,
      metadata: obs.metadata || {},
      usage: obs.usage || {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      totalTokens: obs.usage?.totalTokens ?? 0,
      totalCostUsd: obs.totalCostUsd,
      offsetPct: bar.offsetPct,
      widthPct: bar.widthPct,
      raw: obs,
    });
    for (const child of kids) {
      walkObs(child, depth + 1, obs.id);
    }
  };

  if (singleRoot) {
    walkObs(singleRoot, 0, null);
  } else {
    const rootBar = calcBar(t.timestamp, t.endTime, t.latencyMs);
    result.push({
      id: TRACE_ROOT_ID,
      parentId: null,
      depth: 0,
      hasChildren: topLevelObs.length > 0,
      name: t.name || t.id,
      type: 'AGENT',
      status: t.status === 'failed' ? 'ERROR' : 'OK',
      level: t.level || 'DEFAULT',
      statusMessage: t.statusMessage,
      model: t.model,
      startTime: t.timestamp || new Date().toISOString(),
      endTime: t.endTime,
      latencyMs: t.latencyMs,
      offsetMs: rootBar.offsetMs,
      input: t.input,
      output: t.output,
      metadata: t.metadata || {},
      usage: t.usage || {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      totalTokens: t.usage?.totalTokens ?? 0,
      totalCostUsd: t.totalCostUsd,
      offsetPct: rootBar.offsetPct,
      widthPct: rootBar.widthPct,
      raw: t,
    });
    for (const obs of topLevelObs) {
      walkObs(obs, 1, TRACE_ROOT_ID);
    }
  }

  return result;
});

const hasExpandableNodes = computed(() => flatNodes.value.some((n) => n.hasChildren));

const visibleNodes = computed(() => {
  const hiddenParents = collapsedIds.value;
  if (hiddenParents.size === 0) return flatNodes.value;

  const nodeMap = new Map<string, TreeNodeView>();
  for (const n of flatNodes.value) nodeMap.set(n.id, n);

  return flatNodes.value.filter((node) => {
    let cur = node.parentId;
    while (cur) {
      if (hiddenParents.has(cur)) return false;
      cur = nodeMap.get(cur)?.parentId ?? null;
    }
    return true;
  });
});

const selectedNode = computed(
  () => flatNodes.value.find((n) => n.id === selectedNodeId.value) ?? flatNodes.value[0] ?? null,
);

const selectedNodeSharePct = computed(() => {
  const lat = selectedNode.value?.latencyMs;
  const total = totalTimelineMs.value;
  if (lat == null || total <= 0) return '';
  const pct = Math.min(100, Math.max(0, (lat / total) * 100));
  if (pct >= 99.5) return '100%';
  return `${pct.toFixed(1)}%`;
});

const metadataEntries = computed(() => {
  const meta = selectedNode.value?.metadata;
  if (!meta || typeof meta !== 'object') return [];
  return Object.entries(meta).filter(([, v]) => v !== undefined && v !== null && v !== '');
});

watch(
  () => props.trace?.id,
  () => {
    collapsedIds.value = new Set();
    inspectorTab.value = 'preview';
    selectedNodeId.value = flatNodes.value[0]?.id ?? '';
  },
  { immediate: true },
);

function toggleCollapse(id: string) {
  const next = new Set(collapsedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsedIds.value = next;
}

function toggleExpandAll() {
  if (collapsedIds.value.size > 0) {
    collapsedIds.value = new Set();
  } else {
    collapsedIds.value = new Set(flatNodes.value.filter((n) => n.hasChildren).map((n) => n.id));
  }
}

function statusLabel(status?: string): string {
  switch (status) {
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'aborted':
      return '已中断';
    case 'running':
      return '运行中';
    default:
      return status || '已完成';
  }
}

function shortTypeLabel(type: string): string {
  switch (type) {
    case 'AGENT':
      return 'AGENT';
    case 'GENERATION':
      return 'LLM';
    case 'TOOL':
      return 'TOOL';
    case 'EVENT':
      return 'HITL';
    default:
      return 'SPAN';
  }
}

function shortId(id: string, maxLen: number): string {
  if (!id || id.length <= maxLen) return id;
  return `${id.slice(0, maxLen)}…`;
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatNum(n: number | null | undefined): string {
  return Number(n ?? 0).toLocaleString();
}

function formatCompact(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

function extractSimplePrompt(val: unknown): string | null {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 1 && keys[0] === 'prompt' && typeof obj.prompt === 'string') {
    return obj.prompt;
  }
  return null;
}

function isContentBlockArray(val: unknown): val is Array<Record<string, unknown>> {
  return (
    Array.isArray(val) &&
    val.length > 0 &&
    val.every((item) => item && typeof item === 'object' && 'type' in item)
  );
}

function blockTitle(blk: Record<string, unknown>): string {
  if (blk.type === 'thinking') return 'Thinking 思考过程';
  if (blk.type === 'text') return 'Assistant 文本输出';
  if (blk.type === 'tool_use') return `Tool Call · ${String(blk.name ?? 'unknown')}`;
  if (blk.type === 'tool_result') return `Tool Result · ${String(blk.tool_use_id ?? '')}`;
  return String(blk.type ?? 'block');
}

function formatBlockContent(blk: Record<string, unknown>): string {
  if (blk.type === 'thinking' && typeof blk.thinking === 'string') return blk.thinking;
  if (blk.type === 'text' && typeof blk.text === 'string') return blk.text;
  if (blk.type === 'tool_use') return JSON.stringify(blk.input ?? {}, null, 2);
  if (blk.type === 'tool_result') {
    return typeof blk.content === 'string' ? blk.content : JSON.stringify(blk.content ?? '', null, 2);
  }
  return JSON.stringify(blk, null, 2);
}

function formatAnyText(val: unknown): string {
  if (typeof val === 'string') return val;
  return JSON.stringify(val, null, 2);
}

function formatMetaVal(v: unknown): string {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

async function copyText(text: string, label: string) {
  await navigator.clipboard.writeText(text);
  ElMessage.success(`已复制 ${label}`);
}
</script>

<style>
/* Override global el-drawer padding for full-bleed split workspace */
.trace-detail-drawer .el-drawer__body {
  padding: 0 !important;
  overflow: hidden !important;
  height: 100%;
}
</style>

<style scoped>
.td-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: #f8fafc;
  overflow: hidden;
}

.td-header {
  background: #ffffff;
  border-bottom: 1px solid #e2e8f0;
  padding: 16px 20px 14px;
  flex-shrink: 0;
}

.td-header-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
}

.td-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
}

.td-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #0f172a;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.td-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.close-drawer-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid #e2e8f0;
  background: #ffffff;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.15s ease;
}
.close-drawer-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
  border-color: #cbd5e1;
}

.id-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  font-size: 12px;
  color: #475569;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  cursor: pointer;
  flex-shrink: 0;
  transition: all 0.15s ease;
}
.id-copy-btn:hover {
  background: #eef2ff;
  border-color: #c7d2fe;
  color: #4338ca;
}

.td-meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  margin-top: 12px;
  padding: 8px 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
}

.td-metrics-group,
.td-context-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}

.metric-chip,
.context-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  font-size: 12px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  color: #334155;
  font-variant-numeric: tabular-nums;
}

.chip-cache {
  background: #f0fdf4;
  border-color: #bbf7d0;
}
.chip-cache .meta-v {
  color: #15803d;
}

.clickable-chip {
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.clickable-chip:hover {
  border-color: #c7d2fe;
  background: #eef2ff;
}

.meta-k {
  color: #64748b;
  font-size: 11.5px;
}
.meta-v {
  color: #0f172a;
  font-weight: 600;
}
.meta-dim {
  color: #64748b;
  font-weight: 500;
}

.tag-pill {
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 500;
  color: #4338ca;
  background: #eef2ff;
  border: 1px solid #c7d2fe;
  border-radius: 999px;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  font-size: 11.5px;
  font-weight: 600;
  border-radius: 999px;
  flex-shrink: 0;
}
.status-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.st-completed {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}
.st-failed {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid #fecaca;
}
.st-aborted {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid #fde68a;
}
.st-running {
  background: #eff6ff;
  color: #1d4ed8;
  border: 1px solid #bfdbfe;
}

/* Split Body */
.td-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  width: 100%;
  position: relative;
}

.td-body.is-resizing {
  user-select: none;
  cursor: col-resize;
}

.td-left {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-height: 0;
  min-width: 260px;
  background: #ffffff;
  overflow: hidden;
}

.td-resizer {
  position: relative;
  width: 7px;
  margin: 0 -3px;
  flex-shrink: 0;
  cursor: col-resize;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
}

.td-resizer::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  transform: translateX(-50%);
  background: #e2e8f0;
  transition: width 0.14s ease, background 0.14s ease;
}

.td-resizer:hover::before,
.td-resizer.active::before {
  width: 2px;
  background: #6366f1;
}

.td-resizer-grip {
  position: relative;
  width: 3px;
  height: 28px;
  border-radius: 999px;
  background: transparent;
  transition: background 0.14s ease;
}

.td-resizer:hover .td-resizer-grip,
.td-resizer.active .td-resizer-grip {
  background: #4f46e5;
}

.td-pane-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid #f1f5f9;
  font-size: 12px;
  color: #64748b;
  flex-shrink: 0;
}

.pane-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pane-title {
  font-weight: 600;
  color: #334155;
}

.pane-count {
  padding: 0 6px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.pane-action-btn {
  margin-left: 4px;
  padding: 1px 7px;
  border-radius: 5px;
  border: 1px solid #e2e8f0;
  background: #ffffff;
  color: #475569;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.12s ease;
}
.pane-action-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.pane-legend {
  display: flex;
  gap: 10px;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.dot-AGENT { background: #6366f1; }
.dot-GENERATION { background: #0ea5e9; }
.dot-TOOL { background: #f59e0b; }
.dot-EVENT { background: #10b981; }
.dot-SPAN { background: #94a3b8; }

/* ===================== MODE 1: TREE VIEW ===================== */
.tree-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 8px 0;
}

.tree-row {
  position: relative;
  cursor: pointer;
  border-left: 3px solid transparent;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.tree-row:hover {
  background: #f8fafc;
}
.tree-row.selected {
  background: #eef2ff;
  border-left-color: #4f46e5;
}
.tree-row.is-error .node-name {
  color: #b91c1c;
}

.tree-row-inner {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 40px;
  padding-right: 14px;
}

.tree-v-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: #e2e8f0;
  pointer-events: none;
}

.tree-h-line {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 1px;
  background: #cbd5e1;
  pointer-events: none;
}

.collapse-btn {
  width: 18px;
  height: 18px;
  border: none;
  background: transparent;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  border-radius: 4px;
  flex-shrink: 0;
  z-index: 1;
}
.collapse-btn:hover {
  background: #e2e8f0;
  color: #0f172a;
}

.leaf-dot-wrap {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.leaf-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  opacity: 0.7;
}

.type-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1.5px 6px;
  border-radius: 4px;
  letter-spacing: 0.03em;
  flex-shrink: 0;
}
.type-badge.xs {
  font-size: 9.5px;
  padding: 1px 5px;
}
.type-badge.lg {
  font-size: 11px;
  padding: 2px 8px;
}
.tb-AGENT { background: #ede9fe; color: #5b21b6; }
.tb-GENERATION { background: #e0f2fe; color: #0369a1; }
.tb-TOOL { background: #fef3c7; color: #b45309; }
.tb-EVENT { background: #d1fae5; color: #047857; }
.tb-SPAN { background: #f1f5f9; color: #475569; }

.node-name {
  font-size: 13px;
  font-weight: 500;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.err-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ef4444;
  flex-shrink: 0;
}

.node-metrics {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.node-tok-pill {
  padding: 1px 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: #64748b;
  font-size: 11px;
}

.node-lat-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  color: #1e293b;
  font-size: 11.5px;
  font-weight: 600;
  min-width: 52px;
  text-align: center;
}

/* ===================== MODE 2: GANTT TIMELINE VIEW ===================== */
.gantt-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.gantt-head {
  display: grid;
  grid-template-columns: 44% 56%;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  flex-shrink: 0;
}

.gantt-col-name {
  padding: 7px 12px;
  font-size: 11.5px;
  font-weight: 600;
  color: #64748b;
  border-right: 1px solid #e2e8f0;
}

.gantt-col-axis {
  position: relative;
  height: 28px;
  font-size: 10.5px;
  color: #64748b;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.axis-tick {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  white-space: nowrap;
}
.tick-0 { left: 8px; }
.tick-25 { left: 25%; transform: translate(-50%, -50%); }
.tick-50 { left: 50%; transform: translate(-50%, -50%); }
.tick-75 { left: 75%; transform: translate(-50%, -50%); }
.tick-100 { right: 8px; }

.gantt-scroll {
  flex: 1;
  overflow-y: auto;
}

.gantt-row {
  display: grid;
  grid-template-columns: 44% 56%;
  min-height: 40px;
  border-bottom: 1px solid #f1f5f9;
  border-left: 3px solid transparent;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.gantt-row:hover {
  background: #f8fafc;
}
.gantt-row.selected {
  background: #eef2ff;
  border-left-color: #4f46e5;
}
.gantt-row.is-error .gantt-node-name {
  color: #b91c1c;
}

.gantt-cell-name {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-right: 10px;
  border-right: 1px solid #f1f5f9;
  min-width: 0;
}

.gantt-indent-spacer {
  width: 14px;
  flex-shrink: 0;
}

.gantt-node-name {
  font-size: 12.5px;
  font-weight: 500;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.gantt-cell-track {
  position: relative;
  display: flex;
  align-items: center;
  padding: 0 8px;
  overflow: hidden;
}

.grid-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  border-left: 1px dashed #e2e8f0;
  pointer-events: none;
}
.gl-25 { left: 25%; }
.gl-50 { left: 50%; }
.gl-75 { left: 75%; }

.gantt-bar {
  position: absolute;
  height: 18px;
  border-radius: 5px;
  min-width: 5px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 0 6px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
  overflow: hidden;
}

.gantt-bar-inner-label {
  font-size: 10.5px;
  font-weight: 600;
  color: #ffffff;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-shadow: 0 1px 1px rgba(15, 23, 42, 0.25);
}

.gantt-bar-outer-label {
  position: absolute;
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
}

.wb-AGENT { background: linear-gradient(90deg, #6366f1, #818cf8); }
.wb-GENERATION { background: linear-gradient(90deg, #0ea5e9, #38bdf8); }
.wb-TOOL { background: linear-gradient(90deg, #f59e0b, #fbbf24); }
.wb-EVENT { background: linear-gradient(90deg, #10b981, #34d399); }
.wb-SPAN { background: #94a3b8; }
.wb-ERROR { background: #ef4444 !important; }

/* ===================== RIGHT INSPECTOR PANE ===================== */
.td-right {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: #f8fafc;
  overflow: hidden;
}

.inspector-head {
  background: #ffffff;
  border-bottom: 1px solid #e2e8f0;
  padding: 14px 20px;
  flex-shrink: 0;
}

.inspector-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inspector-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.share-pill {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.inspector-sub-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-top: 10px;
  font-size: 12px;
  color: #334155;
  font-variant-numeric: tabular-nums;
}

.sub-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.sub-meta-k {
  color: #64748b;
}

.inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11.5px;
  color: #0f172a;
}

.inspector-tabs {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 8px 20px 20px;
  overflow-y: auto;
}

.io-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.io-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  overflow: hidden;
}

.io-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 14px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
}

.io-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 700;
  color: #334155;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.io-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.io-dot-in { background: #6366f1; }
.io-dot-out { background: #10b981; }
.io-dot-meta { background: #64748b; }

.meta-count-hint {
  font-size: 11.5px;
  color: #94a3b8;
}

.io-card-body {
  padding: 14px;
}

.prompt-preview-box {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-left: 3px solid #6366f1;
  border-radius: 8px;
  padding: 10px 14px;
}

.prompt-preview-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #6366f1;
  margin-bottom: 4px;
}

.prompt-preview-text {
  font-size: 13.5px;
  line-height: 1.65;
  color: #0f172a;
  white-space: pre-wrap;
  word-break: break-word;
}

.io-pre {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #f1f5f9;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.6;
  color: #1e293b;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 420px;
  overflow-y: auto;
}

.empty-val {
  font-size: 12.5px;
  color: #94a3b8;
  font-style: italic;
}

.content-block {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  margin-bottom: 10px;
  overflow: hidden;
}
.content-block:last-child {
  margin-bottom: 0;
}
.content-block.cb-thinking {
  border-style: dashed;
  border-color: #c7d2fe;
  background: #f5f3ff;
}
.content-block.cb-tool_use {
  border-color: #fde68a;
  background: #fffbeb;
}
.content-block.cb-tool_result {
  border-color: #bae6fd;
  background: #f0f9ff;
}
.cb-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  background: rgba(248, 250, 252, 0.8);
  border-bottom: 1px solid rgba(148, 163, 184, 0.2);
}
.cb-copy-btn {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 11.5px;
  cursor: pointer;
  padding: 1px 6px;
  border-radius: 4px;
}
.cb-copy-btn:hover {
  background: #e2e8f0;
  color: #0f172a;
}

.cb-prose {
  padding: 12px 14px;
  font-size: 13.5px;
  line-height: 1.7;
  color: #0f172a;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 420px;
  overflow-y: auto;
}

.cb-pre {
  margin: 0;
  padding: 10px 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.55;
  color: #1e293b;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow-y: auto;
}

.meta-kv-grid {
  padding: 6px 14px;
  display: flex;
  flex-direction: column;
}
.meta-kv-row {
  display: grid;
  grid-template-columns: minmax(120px, 180px) minmax(0, 1fr);
  gap: 12px;
  font-size: 12px;
  padding: 7px 0;
  border-bottom: 1px dashed #f1f5f9;
  align-items: baseline;
}
.meta-kv-row:last-child {
  border-bottom: none;
}
.meta-kv-key {
  color: #64748b;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-all;
}
.meta-kv-val {
  color: #0f172a;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  word-break: break-all;
  cursor: pointer;
  border-radius: 4px;
  padding: 1px 4px;
  margin: -1px -4px;
  transition: background 0.12s ease;
}
.meta-kv-val:hover {
  background: #eef2ff;
  color: #4338ca;
}

.raw-json-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.raw-json-bar {
  display: flex;
  justify-content: flex-end;
}
.json-code-box {
  margin: 0;
  background: #0f172a;
  color: #e2e8f0;
  padding: 16px;
  border-radius: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.6;
  overflow: auto;
  max-height: calc(100vh - 280px);
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
</style>
