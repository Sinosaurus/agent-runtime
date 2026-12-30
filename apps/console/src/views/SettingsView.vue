<template>
  <div class="page-shell" v-loading="loading">
    <div class="page-hero">
      <div>
        <h1 class="page-hero-title">系统与 SSO 设置</h1>
        <p class="page-hero-sub">
          热切换独立 SSO / 企业网关托管 / 内网直通模式与全局 401 退出策略，保存后立即持久化生效，无需重启服务。
        </p>
      </div>
      <div class="page-hero-actions">
        <el-button @click="loadSettings">重置未保存修改</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">保存并立即生效</el-button>
      </div>
    </div>

    <!-- Step 1: Visual Mode Selector Cards -->
    <el-card shadow="never">
      <template #header>
        <div class="section-head-title">1. 选择认证接入模式</div>
      </template>

      <div class="mode-grid">
        <button
          v-for="item in modeOptions"
          :key="item.value"
          type="button"
          class="mode-card"
          :class="{ selected: form.authMode === item.value }"
          @click="form.authMode = item.value"
        >
          <div class="mode-card-top">
            <span class="mode-card-title">{{ item.title }}</span>
            <span class="mode-tag">{{ item.badge }}</span>
          </div>
          <p class="mode-card-desc">{{ item.desc }}</p>
        </button>
      </div>

      <div v-if="form.authMode === 'oidc'" class="toggle-row mt-16">
        <div>
          <div class="toggle-title">未登录自动跳转外部 SSO</div>
          <div class="toggle-desc">开启后访问控制台将直接 302 跳转 Keycloak 登录页，不再停留本地登录页</div>
        </div>
        <el-switch v-model="form.autoRedirectToSso" />
      </div>
    </el-card>

    <!-- Step 2: 401 Logout Policy -->
    <el-card shadow="never">
      <template #header>
        <div class="section-head-title">2. 全局 401 退出策略（覆盖 REST 接口与 SSE 对话流）</div>
      </template>

      <el-form :model="form" label-position="top" class="settings-form">
        <div class="form-section">
          <div class="form-section-head">
            <span class="form-section-title">会话失效拦截动作</span>
            <span class="form-section-sub">覆盖 REST API 与 AG-UI SSE 流</span>
          </div>
          <el-row :gutter="18">
            <el-col :span="12">
              <el-form-item label="接口或流式对话返回 401 时动作">
                <el-select v-model="form.on401Action" style="width: 100%">
                  <el-option label="退出并跳转指定地址（推荐网关模式）" value="redirect-logout" />
                  <el-option label="退出并跳转登录页（推荐 OIDC 模式）" value="redirect-login" />
                  <el-option label="清空会话并刷新页面（交由网关拦截）" value="reload" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="401 退出跳转地址">
                <el-input
                  v-model="form.unauthorizedRedirectUrl"
                  placeholder="例如 /oauth2/sign_out 或 https://gateway.corp.internal/logout"
                />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="点击左下角退出按钮时的优先跳转地址（可选）">
            <el-input
              v-model="form.gatewayLogoutUrl"
              placeholder="留空时：OIDC 模式自动走 Keycloak 单点登出，其余模式回到登录页"
            />
          </el-form-item>
        </div>
      </el-form>
    </el-card>

    <!-- Step 3A: OIDC Config -->
    <el-card v-if="form.authMode === 'oidc'" shadow="never">
      <template #header>
        <div class="card-head">
          <span class="section-head-title">3. 集群外独立 SSO（Keycloak / OIDC）对接参数</span>
          <el-button size="small" plain :loading="testing" @click="handleTestDiscovery">
            测试 Discovery 连通性
          </el-button>
        </div>
      </template>

      <el-form :model="form" label-position="top" class="settings-form">
        <div class="form-section">
          <div class="form-section-head">
            <span class="form-section-title">身份提供商（Identity Provider）</span>
            <span class="form-section-sub">支持 Authorization Code + PKCE</span>
          </div>

          <el-form-item label="OIDC Issuer URL" required>
            <el-input
              v-model="form.issuerUrl"
              placeholder="例如 https://sso.corp.internal/sso/realms/enterprise"
            />
            <div class="field-hint">
              系统将自动请求 <code>/.well-known/openid-configuration</code> 发现授权与令牌端点
            </div>
          </el-form-item>

          <el-row :gutter="18">
            <el-col :span="12">
              <el-form-item label="Client ID" required>
                <el-input v-model="form.clientId" placeholder="例如 nova-agent-console" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="Client Secret">
                <el-input
                  v-model="form.clientSecret"
                  type="password"
                  show-password
                  :placeholder="hasClientSecret ? '已配置（留空保持不变）' : 'Public PKCE 客户端可留空'"
                />
              </el-form-item>
            </el-col>
          </el-row>

          <el-row :gutter="18">
            <el-col :span="12">
              <el-form-item label="回调地址 Redirect URI" required>
                <el-input
                  v-model="form.redirectUri"
                  placeholder="例如 https://agent.corp.internal/api/sso/callback"
                />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="登录后跳转前端地址">
                <el-input v-model="form.frontendUrl" placeholder="例如 /chat 或 https://agent.corp.internal/chat" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="管理员 LDAP / SSO 组映射（逗号分隔，兼容 AD DN）">
            <el-input
              v-model="adminGroupsText"
              placeholder="例如 admin, agent-admin, Domain Admins"
            />
          </el-form-item>
        </div>
      </el-form>
    </el-card>

    <!-- Step 3B: Skip Mode Default Identity -->
    <el-card v-if="form.authMode === 'skip'" shadow="never">
      <template #header>
        <div class="section-head-title">3. 内网直通默认身份（仅无上游网关 Header 时兜底）</div>
      </template>

      <el-form :model="form" label-position="top" class="settings-form">
        <div class="form-section">
          <div class="form-section-head">
            <span class="form-section-title">默认兜底身份</span>
            <span class="form-section-sub">适合离线内网与本地联调</span>
          </div>
          <el-row :gutter="18">
            <el-col :span="8">
              <el-form-item label="默认用户 ID">
                <el-input v-model="form.skipUserId" />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="默认显示名称">
                <el-input v-model="form.skipDisplayName" />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="默认角色（逗号分隔）">
                <el-input v-model="skipRolesText" placeholder="例如 admin, user" />
              </el-form-item>
            </el-col>
          </el-row>
        </div>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ElMessage } from 'element-plus';
import { onMounted, reactive, ref } from 'vue';
import { apiRequest } from '@/api/http';
import { useAuthStore, type SsoAuthMode, type UnauthorizedAction } from '@/stores/auth';

const modeOptions: { value: SsoAuthMode; title: string; badge: string; desc: string }[] = [
  {
    value: 'oidc',
    title: 'OIDC 独立 SSO',
    badge: 'Keycloak + LDAP',
    desc: '直连集群外独立部署的企业 Keycloak，支持 Authorization Code + PKCE 与 LDAP 组角色映射。',
  },
  {
    value: 'gateway',
    title: '企业网关托管',
    badge: '跳过登录页',
    desc: '由上游企业网关统一拦截认证并透传身份 Header；会话过期返回 401 时按策略自动退出。',
  },
  {
    value: 'skip',
    title: '内网直通 / 调试',
    badge: '免登模式',
    desc: '优先识别网关 Header，缺失时降级使用可配置的默认管理员身份，适合本地与离线联调。',
  },
];

const auth = useAuthStore();
const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const hasClientSecret = ref(false);
const adminGroupsText = ref('');
const skipRolesText = ref('');

const form = reactive({
  authMode: 'gateway' as SsoAuthMode,
  autoRedirectToSso: false,
  on401Action: 'redirect-logout' as UnauthorizedAction,
  unauthorizedRedirectUrl: '',
  gatewayLogoutUrl: '',
  issuerUrl: '',
  clientId: '',
  clientSecret: '',
  redirectUri: '',
  frontendUrl: '/chat',
  skipUserId: 'gateway-admin',
  skipDisplayName: '内网直通管理员',
});

async function loadSettings() {
  loading.value = true;
  try {
    const data = await apiRequest<Record<string, unknown>>('/api/sso/settings');
    form.authMode = (data.authMode as SsoAuthMode) || 'gateway';
    form.autoRedirectToSso = Boolean(data.autoRedirectToSso);
    form.on401Action = (data.on401Action as UnauthorizedAction) || 'redirect-logout';
    form.unauthorizedRedirectUrl = String(data.unauthorizedRedirectUrl ?? '');
    form.gatewayLogoutUrl = String(data.gatewayLogoutUrl ?? '');
    form.issuerUrl = String(data.issuerUrl ?? '');
    form.clientId = String(data.clientId ?? '');
    form.clientSecret = '';
    form.redirectUri = String(data.redirectUri ?? '');
    form.frontendUrl = String(data.frontendUrl ?? '/chat');
    form.skipUserId = String(data.skipUserId ?? 'gateway-admin');
    form.skipDisplayName = String(data.skipDisplayName ?? '内网直通管理员');
    hasClientSecret.value = Boolean(data.hasClientSecret);
    adminGroupsText.value = Array.isArray(data.adminGroups) ? data.adminGroups.join(', ') : '';
    skipRolesText.value = Array.isArray(data.skipRoles) ? data.skipRoles.join(', ') : 'admin, user';
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '加载配置失败');
  } finally {
    loading.value = false;
  }
}

async function handleSave() {
  saving.value = true;
  try {
    const payload: Record<string, unknown> = {
      authMode: form.authMode,
      autoRedirectToSso: form.autoRedirectToSso,
      on401Action: form.on401Action,
      unauthorizedRedirectUrl: form.unauthorizedRedirectUrl.trim(),
      gatewayLogoutUrl: form.gatewayLogoutUrl.trim(),
      issuerUrl: form.issuerUrl.trim(),
      clientId: form.clientId.trim(),
      redirectUri: form.redirectUri.trim(),
      frontendUrl: form.frontendUrl.trim() || '/chat',
      adminGroups: adminGroupsText.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      skipUserId: form.skipUserId.trim() || 'gateway-admin',
      skipDisplayName: form.skipDisplayName.trim() || '内网直通管理员',
      skipRoles: skipRolesText.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    if (form.clientSecret.trim()) {
      payload.clientSecret = form.clientSecret.trim();
    }

    await apiRequest('/api/sso/settings', { method: 'PUT', body: payload });
    await auth.bootstrap();
    ElMessage.success('SSO 与 401 策略配置已保存并立即生效');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '保存失败');
  } finally {
    saving.value = false;
  }
}

async function handleTestDiscovery() {
  if (!form.issuerUrl.trim()) {
    ElMessage.warning('请先填写 OIDC Issuer URL');
    return;
  }
  testing.value = true;
  try {
    const res = await apiRequest<{ issuer: string; authorizationEndpoint: string }>(
      '/api/sso/test-discovery',
      { method: 'POST', body: { issuerUrl: form.issuerUrl.trim() } },
    );
    ElMessage.success(`连通成功！Issuer: ${res.issuer}`);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '独立 SSO 连通测试失败');
  } finally {
    testing.value = false;
  }
}

onMounted(loadSettings);
</script>

<style scoped>
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.section-head-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.mode-card {
  text-align: left;
  padding: 15px 16px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle);
  background: #ffffff;
  cursor: pointer;
  font-family: inherit;
  transition: all 0.14s ease;
}

.mode-card:hover {
  border-color: var(--border-strong);
  background: #fafafa;
}

.mode-card.selected {
  border-color: var(--brand-primary);
  background: var(--brand-soft);
  box-shadow: 0 0 0 1px var(--brand-primary);
}

.mode-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.mode-card-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--text-primary);
}

.mode-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  background: #fafafa;
  border: 1px solid var(--border-subtle);
  color: var(--text-secondary);
}

.mode-card.selected .mode-tag {
  background: #ffffff;
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.mode-card-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.mt-16 {
  margin-top: 16px;
}

.settings-form {
  max-width: 920px;
}
</style>
