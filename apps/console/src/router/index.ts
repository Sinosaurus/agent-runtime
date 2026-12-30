import { createRouter, createWebHistory } from 'vue-router';
import ConsoleLayout from '@/layouts/ConsoleLayout.vue';
import { useAuthStore } from '@/stores/auth';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/',
      component: ConsoleLayout,
      redirect: '/chat',
      children: [
        {
          path: 'chat',
          name: 'chat',
          component: () => import('@/views/ChatView.vue'),
          meta: { title: '智能体对话台' },
        },
        {
          path: 'agents',
          name: 'agents',
          component: () => import('@/views/AgentsView.vue'),
          meta: { title: '智能体管理', requiresAdmin: true },
        },
        {
          path: 'skills',
          name: 'skills',
          component: () => import('@/views/SkillsView.vue'),
          meta: { title: 'Skill 技能库', requiresAdmin: true },
        },
        {
          path: 'governance',
          name: 'governance',
          component: () => import('@/views/GovernanceView.vue'),
          meta: { title: 'MCP 与模型治理', requiresAdmin: true },
        },
        {
          path: 'traces',
          name: 'traces',
          component: () => import('@/views/TracesView.vue'),
          meta: { title: '调用观测与审计' },
        },
        {
          path: 'settings',
          name: 'settings',
          component: () => import('@/views/SettingsView.vue'),
          meta: { title: '系统与 SSO 设置', requiresAdmin: true },
        },
      ],
    },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.initialized) {
    await auth.bootstrap();
  }

  if (!to.meta.public && !auth.isAuthenticated) {
    const cfg = auth.ssoConfig;
    // OIDC 自动跳转模式：直接跳独立 Keycloak 登录页，无需停留本地登录页
    if (cfg?.mode === 'oidc' && cfg.oidcEnabled && cfg.autoRedirectToSso) {
      auth.loginWithSso(to.fullPath);
      return false;
    }
    // 网关托管模式但当前会话 401：按配置的 401 策略执行退出/跳转
    if (cfg?.mode === 'gateway' && (cfg.unauthorizedRedirectUrl || cfg.gatewayLogoutUrl)) {
      const redirected = await auth.handleUnauthorized();
      if (redirected) return false;
    }
    return { path: '/login', query: { redirect: to.fullPath } };
  }

  if (to.path === '/login' && auth.isAuthenticated) {
    return { path: '/chat' };
  }
  if (to.meta.requiresAdmin && !auth.isAdmin) {
    return { path: '/chat' };
  }
  return true;
});

export default router;
