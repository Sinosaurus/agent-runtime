<template>
  <div class="page-shell traces-page">
    <div class="page-hero">
      <div>
        <h1 class="page-hero-title">
          <span>调用观测与审计</span>
          <span class="count-pill">{{ meta.totalItems }}</span>
        </h1>
        <p class="page-hero-sub">
          基于 PostgreSQL + OpenTelemetry / OpenInference 链路存储，可视化还原智能体推理、模型生成、工具执行与人工审批全链路瀑布流。
        </p>
      </div>
      <div class="page-hero-actions">
        <el-button :loading="loading" @click="loadTraces">
          <el-icon style="margin-right: 4px"><Refresh /></el-icon>
          刷新
        </el-button>
      </div>
    </div>

    <el-alert
      v-if="!configured && !loading"
      type="warning"
      show-icon
      :closable="false"
      title="尚未配置 TRACE_DATABASE_URL，当前链路持久化未启用"
      description="请在 .env.local 或 K8s ConfigMap 中为 runtime 与 control-plane 配置相同的 PostgreSQL 连接串 TRACE_DATABASE_URL 后重启生效。"
    />

    <el-alert
      v-else-if="storeError && !loading"
      type="error"
      show-icon
      :closable="false"
      title="PostgreSQL 链路存储连接失败（请确认已执行 pnpm deps:up 或数据库可达）"
      :description="storeError"
    />

    <!-- Unified 5-Column Metric Strip -->
    <div class="kpi-strip">
      <div class="kpi-cell">
        <div class="kpi-label">总调用链路</div>
        <div class="kpi-value">{{ summary.totalTraces.toLocaleString() }}</div>
        <div class="kpi-sub">Traces</div>
      </div>

      <div class="kpi-cell">
        <div class="kpi-label">异常 / 失败数</div>
        <div class="kpi-value" :class="summary.errorCount > 0 ? 'kpi-danger' : 'kpi-ok'">
          {{ summary.errorCount.toLocaleString() }}
        </div>
        <div class="kpi-sub">{{ summary.errorCount > 0 ? '需排查异常链路' : '全部健康完成' }}</div>
      </div>

      <div class="kpi-cell">
        <div class="kpi-label">平均耗时</div>
        <div class="kpi-value">{{ formatDuration(summary.avgLatencyMs) }}</div>
        <div class="kpi-sub">端到端平均延迟</div>
      </div>

      <div class="kpi-cell">
        <div class="kpi-label">累计 Tokens</div>
        <div class="kpi-value mono">{{ summary.totalTokens.toLocaleString() }}</div>
        <div class="kpi-sub">Prompt + Completion</div>
      </div>

      <div class="kpi-cell">
        <div class="kpi-label">累计费用</div>
        <div class="kpi-value mono">${{ summary.totalCostUsd.toFixed(4) }}</div>
        <div class="kpi-sub">预估总成本 (USD)</div>
      </div>
    </div>

    <!-- Filter Bar -->
    <el-card shadow="never" class="filter-card">
      <div class="filter-bar">
        <el-input
          v-model="filters.search"
          placeholder="搜索 Trace 名称 / ID / Prompt 关键词"
          class="filter-search"
          clearable
          @keyup.enter="handleSearch"
        >
          <template #prefix>
            <el-icon><Search /></el-icon>
          </template>
        </el-input>

        <el-input
          v-model="filters.tags"
          placeholder="标签筛选，如 agent:ops-agent"
          class="filter-tags"
          clearable
          @keyup.enter="handleSearch"
        >
          <template #prefix>
            <el-icon><PriceTag /></el-icon>
          </template>
        </el-input>

        <el-input
          v-model="filters.sessionId"
          placeholder="按 Session ID 筛选"
          class="filter-session"
          clearable
          @keyup.enter="handleSearch"
        />

        <el-select
          v-model="filters.status"
          placeholder="全部状态"
          clearable
          class="filter-status"
          @change="handleSearch"
        >
          <el-option label="已完成" value="completed" />
          <el-option label="运行中" value="running" />
          <el-option label="失败" value="failed" />
          <el-option label="已中断" value="aborted" />
        </el-select>

        <div class="filter-actions">
          <el-button type="primary" :loading="loading" @click="handleSearch">查询</el-button>
          <el-button @click="resetFilters">重置</el-button>
        </div>
      </div>
    </el-card>

    <!-- Traces Table -->
    <el-card shadow="never" class="table-card">
      <el-table
        :data="traces"
        v-loading="loading"
        row-class-name="clickable-row"
        @row-click="handleRowClick"
      >
        <el-table-column label="Trace / 输入预览" min-width="320">
          <template #default="{ row }">
            <div class="trace-cell">
              <div class="trace-cell-top">
                <span class="status-dot-sm" :class="`sd-${row.status || 'completed'}`" />
                <span class="trace-name" :title="row.name || row.id">{{ row.name || row.id }}</span>
                <span v-if="row.agentId" class="agent-pill">{{ row.agentId }}</span>
              </div>
              <div v-if="row.inputPreview" class="trace-preview" :title="row.inputPreview">
                {{ row.inputPreview }}
              </div>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="模型" width="210">
          <template #default="{ row }">
            <span v-if="row.model" class="model-pill" :title="row.model">{{ row.model }}</span>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>

        <el-table-column label="用户 / Session" width="190">
          <template #default="{ row }">
            <div class="user-session-col">
              <span v-if="row.userId" class="user-pill" :title="row.userId">
                <el-icon :size="12"><User /></el-icon>
                <span>{{ row.userId }}</span>
              </span>
              <span
                v-if="row.sessionId"
                class="session-link"
                title="点击按此 Session 筛选"
                @click.stop="filterBySession(row.sessionId)"
              >
                {{ shortText(row.sessionId, 18) }}
              </span>
              <span v-if="!row.userId && !row.sessionId" class="muted">-</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="Spans" width="84" align="center">
          <template #default="{ row }">
            <span class="span-count-pill">{{ row.observationCount ?? 0 }}</span>
          </template>
        </el-table-column>

        <el-table-column label="Tokens (In → Out)" width="180">
          <template #default="{ row }">
            <div v-if="row.totalTokens > 0" class="token-cell">
              <span class="token-main">
                {{ formatCompact(row.promptTokens) }}
                <span class="token-arrow">→</span>
                {{ formatCompact(row.completionTokens) }}
              </span>
              <span class="token-total">共 {{ formatCompact(row.totalTokens) }}</span>
            </div>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>

        <el-table-column label="耗时" width="104" align="center">
          <template #default="{ row }">
            <span v-if="row.latencyMs != null" class="latency-pill" :class="`lp-${latencyLevel(row.latencyMs)}`">
              {{ formatDuration(row.latencyMs) }}
            </span>
            <span v-else class="muted">-</span>
          </template>
        </el-table-column>

        <el-table-column label="时间" width="172">
          <template #default="{ row }">
            <span class="time-text">{{ formatTime(row.timestamp) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="126" align="right" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" class="detail-action-btn" @click.stop="openDetail(row.id)">
              查看链路
              <el-icon class="action-arrow"><ArrowRight /></el-icon>
            </el-button>
          </template>
        </el-table-column>

        <template #empty>
          <el-empty description="暂无链路数据，发起一次智能体对话后将自动采集并落盘到 PostgreSQL" :image-size="72" />
        </template>
      </el-table>

      <div v-if="meta.totalItems > 0" class="pagination-bar">
        <span class="pagination-summary">共 {{ meta.totalItems }} 条调用链路</span>
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="limit"
          :page-sizes="[20, 50, 100]"
          :total="meta.totalItems"
          layout="sizes, prev, pager, next"
          background
          @size-change="handleSizeChange"
          @current-change="loadTraces"
        />
      </div>
    </el-card>

    <TraceDetailDrawer v-model="detailVisible" :trace="currentTrace" />
  </div>
</template>

<script setup lang="ts">
import {
  ArrowRight,
  PriceTag,
  Refresh,
  Search,
  User,
} from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { onMounted, reactive, ref } from 'vue';
import { apiRequest } from '@/api/http';
import TraceDetailDrawer, { type TraceDetail } from '@/components/TraceDetailDrawer.vue';

interface TraceRow {
  id: string;
  name: string;
  userId: string | null;
  sessionId: string | null;
  agentId: string | null;
  model: string | null;
  status: string;
  level: string;
  inputPreview: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  totalCostUsd: number | null;
  observationCount: number;
  latencyMs: number | null;
  timestamp: string | null;
}

interface TracesResponse {
  configured?: boolean;
  connected?: boolean;
  error?: string;
  data?: TraceRow[];
  meta?: {
    page: number;
    limit: number;
    totalItems: number;
    totalPages: number;
  };
  summary?: {
    totalTraces: number;
    errorCount: number;
    avgLatencyMs: number;
    totalTokens: number;
    totalCostUsd: number;
  };
}

const loading = ref(false);
const configured = ref(true);
const storeError = ref('');
const page = ref(1);
const limit = ref(20);
const filters = reactive({
  search: '',
  tags: '',
  sessionId: '',
  status: '',
});

const traces = ref<TraceRow[]>([]);
const meta = reactive({ totalItems: 0, totalPages: 0 });
const summary = reactive({
  totalTraces: 0,
  errorCount: 0,
  avgLatencyMs: 0,
  totalTokens: 0,
  totalCostUsd: 0,
});

const detailVisible = ref(false);
const currentTrace = ref<TraceDetail | null>(null);

async function loadTraces() {
  loading.value = true;
  try {
    const query = new URLSearchParams();
    query.set('page', String(page.value));
    query.set('limit', String(limit.value));
    if (filters.search.trim()) query.set('search', filters.search.trim());
    if (filters.tags.trim()) query.set('tags', filters.tags.trim());
    if (filters.sessionId.trim()) query.set('sessionId', filters.sessionId.trim());
    if (filters.status) query.set('status', filters.status);

    const res = await apiRequest<TracesResponse>(`/api/platform/traces?${query.toString()}`);
    configured.value = res.configured !== false;
    storeError.value = res.connected === false && res.error ? res.error : '';
    traces.value = res.data ?? [];
    meta.totalItems = res.meta?.totalItems ?? traces.value.length;
    meta.totalPages = res.meta?.totalPages ?? 1;
    summary.totalTraces = res.summary?.totalTraces ?? meta.totalItems;
    summary.errorCount = res.summary?.errorCount ?? 0;
    summary.avgLatencyMs = res.summary?.avgLatencyMs ?? 0;
    summary.totalTokens = res.summary?.totalTokens ?? 0;
    summary.totalCostUsd = res.summary?.totalCostUsd ?? 0;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载调用链路失败');
  } finally {
    loading.value = false;
  }
}

function handleSearch() {
  page.value = 1;
  void loadTraces();
}

function handleSizeChange() {
  page.value = 1;
  void loadTraces();
}

function resetFilters() {
  filters.search = '';
  filters.tags = '';
  filters.sessionId = '';
  filters.status = '';
  page.value = 1;
  void loadTraces();
}

function filterBySession(sessionId: string) {
  filters.sessionId = sessionId;
  page.value = 1;
  void loadTraces();
}

function handleRowClick(row: TraceRow) {
  void openDetail(row.id);
}

async function openDetail(traceId: string) {
  try {
    currentTrace.value = await apiRequest<TraceDetail>(
      `/api/platform/traces/${encodeURIComponent(traceId)}`,
    );
    detailVisible.value = true;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '获取 Trace 详情失败');
  }
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '-';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function latencyLevel(ms: number): 'fast' | 'normal' | 'slow' {
  if (ms < 3000) return 'fast';
  if (ms < 15000) return 'normal';
  return 'slow';
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function shortText(str: string, maxLen: number): string {
  return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

onMounted(loadTraces);
</script>

<style scoped>
.traces-page {
  gap: 16px;
}

/* Unified 5-Column Metric Strip */
.kpi-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
}

@media (max-width: 1120px) {
  .kpi-strip {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.kpi-cell {
  padding: 15px 18px;
  border-right: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.kpi-cell:last-child {
  border-right: none;
}

.kpi-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.kpi-value {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.kpi-value.kpi-danger {
  color: var(--danger);
}

.kpi-value.kpi-ok {
  color: var(--text-primary);
}

.kpi-sub {
  font-size: 11.5px;
  color: var(--text-muted);
}

/* Filter Card */
.filter-card :deep(.el-card__body) {
  padding: 12px 14px;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.filter-search {
  flex: 1 1 260px;
  min-width: 220px;
}

.filter-tags {
  width: 220px;
}

.filter-session {
  width: 190px;
}

.filter-status {
  width: 124px;
}

.filter-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

/* Table Card */
.table-card :deep(.el-table) {
  --el-table-row-hover-bg-color: #fafafa;
}

.table-card :deep(.el-table .cell) {
  padding-left: 16px;
  padding-right: 16px;
}

.trace-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.trace-cell-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.status-dot-sm {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.sd-completed {
  background: var(--success);
}
.sd-failed {
  background: var(--danger);
}
.sd-aborted {
  background: var(--warning);
}
.sd-running {
  background: var(--info);
}

.trace-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.agent-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  background: var(--bg-subtle);
  border: 1px solid var(--border-subtle);
  flex-shrink: 0;
  white-space: nowrap;
}

.trace-preview {
  font-size: 12px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-left: 15px;
}

.model-pill {
  display: inline-block;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: 5px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-session-col {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.user-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 5px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-link {
  font-size: 11.5px;
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  cursor: pointer;
  padding-left: 2px;
}
.session-link:hover {
  color: var(--text-primary);
  text-decoration: underline;
}

.span-count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 21px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--bg-canvas);
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.token-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.token-main {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.token-arrow {
  color: var(--text-muted);
  margin: 0 2px;
}

.token-total {
  font-size: 11px;
  color: var(--text-muted);
}

.latency-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 8px;
  border-radius: 5px;
  font-size: 11.5px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}
.lp-fast {
  background: #f0fdf4;
  color: #15803d;
  border: 1px solid #bbf7d0;
}
.lp-normal {
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
}
.lp-slow {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid #fde68a;
}

.muted {
  color: var(--text-muted);
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.time-text {
  font-size: 12px;
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.detail-action-btn {
  font-weight: 500 !important;
  gap: 2px;
  white-space: nowrap;
}

.action-arrow {
  font-size: 12px;
  transition: transform 0.14s ease;
}

.detail-action-btn:hover .action-arrow {
  transform: translateX(2px);
}

.pagination-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
  border-bottom-left-radius: var(--radius-md);
  border-bottom-right-radius: var(--radius-md);
}

.pagination-summary {
  font-size: 12px;
  color: var(--text-secondary);
}

:deep(.clickable-row) {
  cursor: pointer;
}
</style>
