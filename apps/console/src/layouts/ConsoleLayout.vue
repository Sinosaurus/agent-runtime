<template>
  <el-container class="console-shell">
    <el-aside
      :width="isCollapsed ? '62px' : '236px'"
      class="console-aside"
      :class="{ collapsed: isCollapsed }"
    >
      <el-tooltip
        :disabled="!isCollapsed"
        content="Nova Agent · Enterprise Runtime"
        placement="right"
      >
        <div class="brand" @click="router.push('/chat')">
          <div class="brand-logo">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z"
                fill="#ffffff"
              />
            </svg>
          </div>
          <div v-show="!isCollapsed" class="brand-copy">
            <div class="brand-title">Nova Agent</div>
            <div class="brand-sub">Enterprise Runtime</div>
          </div>
        </div>
      </el-tooltip>

      <nav class="nav-scroll">
        <div v-for="group in visibleNavGroups" :key="group.label" class="nav-group">
          <div v-if="!isCollapsed" class="nav-label">{{ group.label }}</div>
          <div v-else class="nav-divider" />

          <el-tooltip
            v-for="item in group.items"
            :key="item.path"
            :disabled="!isCollapsed"
            :content="item.title"
            placement="right"
            :show-after="120"
          >
            <button
              type="button"
              class="nav-item"
              :class="{ active: route.path === item.path }"
              @click="router.push(item.path)"
            >
              <el-icon class="nav-icon"><component :is="item.icon" /></el-icon>
              <span v-show="!isCollapsed" class="nav-text">{{ item.title }}</span>
            </button>
          </el-tooltip>
        </div>
      </nav>

      <div class="aside-footer">
        <div v-if="!isCollapsed" class="user-card">
          <div class="user-avatar">{{ userInitial }}</div>
          <div class="user-meta">
            <div class="user-name" :title="displayName">{{ displayName }}</div>
            <div class="user-badges" :title="`${primaryRole} · ${authSourceLabel}`">
              <span class="role-dot" :class="auth.isAdmin ? 'admin' : 'user'" />
              <span class="user-badge-text">{{ primaryRole }} · {{ authSourceLabel }}</span>
            </div>
          </div>
          <el-tooltip content="退出登录" placement="top">
            <button type="button" class="logout-btn" aria-label="退出登录" @click="handleLogout">
              <el-icon><SwitchButton /></el-icon>
            </button>
          </el-tooltip>
        </div>

        <div v-else class="user-card-collapsed">
          <el-tooltip :content="`${displayName}（${primaryRole} · ${authSourceLabel}）`" placement="right">
            <div class="user-avatar">{{ userInitial }}</div>
          </el-tooltip>
          <el-tooltip content="退出登录" placement="right">
            <button type="button" class="logout-btn" aria-label="退出登录" @click="handleLogout">
              <el-icon><SwitchButton /></el-icon>
            </button>
          </el-tooltip>
        </div>
      </div>
    </el-aside>

    <el-container class="console-body">
      <el-header class="console-header">
        <div class="header-left">
          <el-tooltip :content="isCollapsed ? '展开左侧菜单' : '收起左侧菜单'" placement="bottom">
            <button
              type="button"
              class="sidebar-toggle-btn"
              :aria-label="isCollapsed ? '展开左侧菜单' : '收起左侧菜单'"
              @click="toggleSidebar"
            >
              <el-icon><component :is="isCollapsed ? Expand : Fold" /></el-icon>
            </button>
          </el-tooltip>
          <div class="header-breadcrumb">
            <span class="crumb-root">控制台</span>
            <span class="crumb-sep">/</span>
            <span class="crumb-current">{{ route.meta.title || '工作台' }}</span>
          </div>
        </div>

        <div class="header-right">
          <button type="button" class="guide-entry-btn" @click="guideVisible = true">
            <el-icon><QuestionFilled /></el-icon>
            <span>使用指南</span>
          </button>
          <div class="mode-pill">
            <span class="status-dot online" />
            <span>{{ authModeLabel }}</span>
          </div>
        </div>
      </el-header>

      <el-main class="console-main" :class="{ 'no-scroll': route.path === '/chat' }">
        <router-view />
      </el-main>
    </el-container>

    <UserGuideDrawer v-model="guideVisible" />
  </el-container>
</template>

<script setup lang="ts">
import {
  ChatDotRound,
  Connection,
  Cpu,
  DataAnalysis,
  Document,
  Expand,
  Fold,
  QuestionFilled,
  Setting,
  SwitchButton,
} from '@element-plus/icons-vue';
import { type Component, computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UserGuideDrawer from '@/components/UserGuideDrawer.vue';
import { useAuthStore } from '@/stores/auth';

const SIDEBAR_STORAGE_KEY = 'nova-console-sidebar-collapsed';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const guideVisible = ref(false);

const isCollapsed = ref<boolean>(
  typeof window !== 'undefined' && window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true',
);

function toggleSidebar() {
  isCollapsed.value = !isCollapsed.value;
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isCollapsed.value));
  } catch {
    // ignore storage errors
  }
}

interface NavItem {
  path: string;
  title: string;
  icon: Component;
  adminOnly?: boolean;
}

interface NavGroup {
  label: string;
  adminOnly?: boolean;
  items: NavItem[];
}

const navGroups: NavGroup[] = [
  {
    label: '工作台',
    items: [{ path: '/chat', title: '智能体对话台', icon: ChatDotRound }],
  },
  {
    label: '编排与治理',
    adminOnly: true,
    items: [
      { path: '/agents', title: '智能体管理', icon: Cpu },
      { path: '/skills', title: 'Skill 技能库', icon: Document },
      { path: '/governance', title: 'MCP 与模型治理', icon: Connection },
    ],
  },
  {
    label: '观测与安全',
    items: [
      { path: '/traces', title: '调用观测与审计', icon: DataAnalysis },
      { path: '/settings', title: '系统与 SSO 设置', icon: Setting, adminOnly: true },
    ],
  },
];

const visibleNavGroups = computed(() =>
  navGroups
    .filter((g) => !g.adminOnly || auth.isAdmin)
    .map((g) => ({
      ...g,
      items: g.items.filter((item) => !item.adminOnly || auth.isAdmin),
    }))
    .filter((g) => g.items.length > 0),
);

const displayName = computed(
  () => auth.user?.displayName || auth.user?.username || '企业用户',
);

const userInitial = computed(() => displayName.value.slice(0, 1).toUpperCase());

const primaryRole = computed(() => {
  const roles = auth.user?.roles || [];
  if (roles.includes('admin')) return '管理员';
  if (roles.includes('operator')) return '运维';
  return '成员';
});

const authSourceLabel = computed(() => {
  const src = auth.user?.source;
  if (src === 'oidc' || src === 'oidc-session') return 'SSO';
  if (src === 'gateway') return '网关';
  if (src === 'skip' || src === 'dev-bypass' || src === 'dev-standalone') return '直通';
  if (src === 'sirius-token') return '令牌';
  if (src === 'system') return '系统';
  return '会话';
});

const authModeLabel = computed(() => {
  const mode = auth.ssoConfig?.mode;
  if (mode === 'oidc') return '独立 SSO (OIDC)';
  if (mode === 'gateway') return '企业网关托管';
  if (mode === 'skip') return '内网直通模式';
  return '已连接';
});

async function handleLogout() {
  await auth.logout();
  await router.push('/login');
}
</script>

<style scoped>
.console-shell {
  height: 100vh;
  background: var(--bg-canvas);
}

.console-aside {
  background: var(--bg-sidebar);
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  user-select: none;
  transition: width 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  overflow: hidden;
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 14px 12px;
  cursor: pointer;
  min-height: 56px;
}

.console-aside.collapsed .brand {
  justify-content: center;
  padding: 14px 0 12px;
}

.brand-logo {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: #18181b;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: 0 1px 2px rgba(9, 9, 11, 0.16);
}

.brand-copy {
  min-width: 0;
  white-space: nowrap;
}

.brand-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--text-primary);
  letter-spacing: -0.02em;
  line-height: 1.2;
}

.brand-sub {
  font-size: 10px;
  color: var(--text-muted);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  margin-top: 2px;
}

.nav-scroll {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.console-aside.collapsed .nav-scroll {
  padding: 6px 10px;
  gap: 2px;
}

.nav-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  letter-spacing: 0.03em;
  padding: 0 10px 4px;
  white-space: nowrap;
}

.nav-divider {
  width: 24px;
  height: 1px;
  margin: 6px auto;
  background: var(--border-strong);
}

.nav-group:first-child .nav-divider {
  display: none;
}

.nav-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.14s ease;
  text-align: left;
  white-space: nowrap;
}

.console-aside.collapsed .nav-item {
  justify-content: center;
  padding: 9px 0;
}

.nav-item:hover {
  background: var(--bg-sidebar-hover);
  color: var(--text-primary);
}

.nav-item.active {
  background: var(--bg-sidebar-active);
  color: var(--text-primary);
  font-weight: 600;
  border-color: var(--border-subtle);
  box-shadow: var(--shadow-xs);
}

.nav-item.active .nav-icon {
  color: var(--text-primary);
}

.nav-icon {
  font-size: 15.5px;
  color: var(--text-muted);
  flex-shrink: 0;
  transition: color 0.14s ease;
}

.nav-item:hover .nav-icon {
  color: var(--text-regular);
}

.nav-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.aside-footer {
  padding: 10px;
  border-top: 1px solid var(--border-subtle);
}

.console-aside.collapsed .aside-footer {
  padding: 10px 8px;
}

.user-card {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-xs);
}

.user-card-collapsed {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.user-avatar {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: #18181b;
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.user-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.user-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-badges {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  line-height: 1.25;
  color: var(--text-muted);
  min-width: 0;
}

.user-badge-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.role-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.role-dot.admin {
  background: #18181b;
}
.role-dot.user {
  background: var(--semantic-success);
}

.logout-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: all 0.14s ease;
}

.logout-btn:hover {
  background: var(--semantic-danger-soft);
  color: var(--semantic-danger);
}

.console-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
}

.console-header {
  height: 48px;
  background: #ffffff;
  border-bottom: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px 0 14px;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.sidebar-toggle-btn {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.14s ease;
  font-size: 15px;
}

.sidebar-toggle-btn:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.header-breadcrumb {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
}

.crumb-root {
  color: var(--text-muted);
  font-weight: 500;
}

.crumb-sep {
  color: var(--border-strong);
}

.crumb-current {
  color: var(--text-primary);
  font-weight: 600;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.guide-entry-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.14s ease;
}

.guide-entry-btn:hover {
  background: var(--bg-subtle);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.mode-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 10px;
  border-radius: 999px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
}

.console-main {
  padding: 22px 26px;
  overflow-y: auto;
  flex: 1;
}

.console-main.no-scroll {
  padding: 0;
  overflow: hidden;
  background: #ffffff;
}
</style>
