<template>
  <div class="login-wrap">
    <div class="login-grid-bg" />
    <div class="login-glow" />

    <div class="login-panel">
      <div class="login-brand">
        <div class="logo-mark">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z"
              fill="#ffffff"
            />
          </svg>
        </div>
        <h1>Nova Agent Console</h1>
        <p class="sub">企业级离线智能体控制面 · 支持独立 SSO 与 LDAP / AD 联邦认证</p>
      </div>

      <div class="mode-banner" :class="modeClass">
        <span class="status-dot" :class="auth.ssoConfig?.mode === 'gateway' ? 'offline' : 'online'" />
        <div class="mode-text">
          <template v-if="auth.ssoConfig?.mode === 'oidc'">
            <strong>已接入企业独立 SSO</strong>
            <span>{{ auth.ssoConfig.issuerUrl }}</span>
          </template>
          <template v-else-if="auth.ssoConfig?.mode === 'gateway'">
            <strong>企业网关托管模式</strong>
            <span>请通过公司统一门户或网关入口访问，系统将自动识别身份</span>
          </template>
          <template v-else-if="auth.ssoConfig?.mode === 'skip'">
            <strong>内网直通 / 本地联调模式</strong>
            <span>无需输入账号密码，点击下方按钮即可直接进入控制台</span>
          </template>
          <template v-else>
            <strong>正在检测认证配置</strong>
            <span>支持 OIDC 单点登录与网关 Header 透传</span>
          </template>
        </div>
      </div>

      <el-button
        v-if="auth.ssoConfig?.oidcEnabled"
        type="primary"
        size="large"
        class="login-btn"
        @click="handleSsoLogin"
      >
        使用企业 SSO 登录（LDAP / AD）
      </el-button>

      <el-button
        v-else
        type="primary"
        size="large"
        class="login-btn"
        :loading="checking"
        @click="handleRetrySession"
      >
        进入智能体控制台
      </el-button>

      <div class="login-foot">
        <span>Agent Runtime · MCPHub · Bifrost · PG Trace</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const checking = ref(false);

const modeClass = computed(() => `mode-${auth.ssoConfig?.mode || 'default'}`);

function handleSsoLogin() {
  const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/chat';
  auth.loginWithSso(redirect);
}

async function handleRetrySession() {
  checking.value = true;
  try {
    await auth.bootstrap();
    if (auth.isAuthenticated) {
      const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : '/chat';
      await router.replace(redirect);
    } else {
      ElMessage.warning('未检测到有效 SSO 会话，请确认已配置 OIDC 或通过企业网关访问');
    }
  } finally {
    checking.value = false;
  }
}
</script>

<style scoped>
.login-wrap {
  position: relative;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fafafa;
  overflow: hidden;
  padding: 24px;
}

.login-grid-bg {
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgba(9, 9, 11, 0.1) 1px, transparent 1px);
  background-size: 22px 22px;
  mask-image: radial-gradient(circle at center, black 35%, transparent 80%);
}

.login-glow {
  display: none;
}

.login-panel {
  position: relative;
  width: 100%;
  max-width: 416px;
  padding: 36px 32px 26px;
  border-radius: 16px;
  background: #ffffff;
  border: 1px solid var(--border-subtle);
  box-shadow: var(--shadow-md);
}

.login-brand {
  text-align: center;
  margin-bottom: 24px;
}

.logo-mark {
  width: 44px;
  height: 44px;
  margin: 0 auto 14px;
  border-radius: 11px;
  background: #18181b;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 12px -2px rgba(9, 9, 11, 0.24);
}

.login-brand h1 {
  margin: 0 0 8px;
  font-size: 20px;
  font-weight: 650;
  color: var(--text-primary);
  letter-spacing: -0.025em;
}

.sub {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.5;
}

.mode-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 10px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  margin-bottom: 20px;
}

.mode-banner .status-dot {
  margin-top: 5px;
}

.mode-banner.mode-oidc {
  background: #fafafa;
  border-color: var(--border-strong);
}

.mode-banner.mode-skip {
  background: #f0fdf4;
  border-color: #bbf7d0;
}

.mode-banner.mode-gateway {
  background: #fffbeb;
  border-color: #fde68a;
}

.mode-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12.5px;
  color: var(--text-secondary);
  word-break: break-all;
}

.mode-text strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.login-btn {
  width: 100%;
  height: 42px;
  font-size: 14px;
  border-radius: 8px !important;
}

.login-foot {
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid #f4f4f5;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-muted);
  letter-spacing: 0.01em;
}
</style>
