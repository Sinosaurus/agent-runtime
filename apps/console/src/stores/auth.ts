import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { apiRequest, registerUnauthorizedHandler } from '@/api/http';

export type SsoAuthMode = 'oidc' | 'gateway' | 'skip';
export type UnauthorizedAction = 'redirect-login' | 'redirect-logout' | 'reload';

export interface SsoPublicConfig {
  mode: SsoAuthMode;
  skipLoginPage: boolean;
  autoRedirectToSso: boolean;
  oidcEnabled: boolean;
  issuerUrl?: string;
  loginUrl?: string;
  logoutUrl: string;
  on401Action: UnauthorizedAction;
  unauthorizedRedirectUrl?: string;
  gatewayLogoutUrl?: string;
}

export interface AuthenticatedUser {
  id: string;
  username?: string;
  displayName?: string;
  email?: string;
  roles: string[];
  tenantId?: string;
  source: string;
}

export const useAuthStore = defineStore('auth', () => {
  const ssoConfig = ref<SsoPublicConfig | null>(null);
  const user = ref<AuthenticatedUser | null>(null);
  const initialized = ref(false);

  const isAuthenticated = computed(() => Boolean(user.value));
  const isAdmin = computed(() =>
    (user.value?.roles ?? []).some((r) => r.toLowerCase() === 'admin'),
  );

  async function bootstrap() {
    try {
      ssoConfig.value = await apiRequest<SsoPublicConfig>('/api/sso/config', {
        skipUnauthorizedHandler: true,
      });
    } catch {
      ssoConfig.value = null;
    }

    try {
      user.value = await apiRequest<AuthenticatedUser>('/api/sso/me', {
        skipUnauthorizedHandler: true,
      });
    } catch {
      user.value = null;
    } finally {
      initialized.value = true;
    }

    registerUnauthorizedHandler(async () => {
      await handleUnauthorized();
    });
  }

  function loginWithSso(returnTo = '/chat') {
    window.location.href = `/api/sso/login?returnTo=${encodeURIComponent(returnTo)}`;
  }

  /**
   * 任意接口或 SSE 返回 401 时统一执行退出登录策略（支持网关托管 / OIDC / 刷新重登）
   */
  async function handleUnauthorized(): Promise<boolean> {
    user.value = null;
    const cfg = ssoConfig.value;
    let backendLogoutUrl: string | undefined;

    try {
      const res = await apiRequest<{ ok: boolean; ssoLogoutUrl?: string }>('/api/sso/logout', {
        method: 'POST',
        skipUnauthorizedHandler: true,
      });
      backendLogoutUrl = res.ssoLogoutUrl;
    } catch {
      // 忽略清理会话时的网络错误
    }

    if (cfg?.on401Action === 'reload') {
      window.location.reload();
      return true;
    }

    if (cfg?.on401Action === 'redirect-logout') {
      const target = cfg.unauthorizedRedirectUrl || cfg.gatewayLogoutUrl || backendLogoutUrl;
      if (target) {
        window.location.href = target;
        return true;
      }
    }

    if (cfg?.mode === 'oidc' && cfg.oidcEnabled && cfg.autoRedirectToSso) {
      loginWithSso(window.location.pathname + window.location.search);
      return true;
    }

    if (window.location.pathname !== '/login') {
      window.location.href = `/login?reason=401&redirect=${encodeURIComponent(window.location.pathname)}`;
      return true;
    }
    return false;
  }

  async function logout() {
    let backendLogoutUrl: string | undefined;
    try {
      const res = await apiRequest<{ ok: boolean; ssoLogoutUrl?: string }>('/api/sso/logout', {
        method: 'POST',
        skipUnauthorizedHandler: true,
      });
      backendLogoutUrl = res.ssoLogoutUrl;
    } finally {
      user.value = null;
    }

    const target =
      ssoConfig.value?.gatewayLogoutUrl ||
      backendLogoutUrl ||
      ssoConfig.value?.unauthorizedRedirectUrl;
    if (target) {
      window.location.href = target;
    }
  }

  return {
    ssoConfig,
    user,
    initialized,
    isAuthenticated,
    isAdmin,
    bootstrap,
    loginWithSso,
    handleUnauthorized,
    logout,
  };
});
