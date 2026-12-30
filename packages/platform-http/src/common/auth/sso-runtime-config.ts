import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type SsoAuthMode = 'oidc' | 'gateway' | 'skip';
export type UnauthorizedAction = 'redirect-login' | 'redirect-logout' | 'reload';

export interface SsoRuntimeSettings {
  authMode: SsoAuthMode;
  autoRedirectToSso: boolean;
  on401Action: UnauthorizedAction;
  unauthorizedRedirectUrl: string;
  gatewayLogoutUrl: string;

  // 独立 SSO (OIDC Relying Party) 配置
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  frontendUrl: string;
  scopes: string;
  adminGroups: string[];
  operatorGroups: string[];
  sessionTtlSeconds: number;
  cookieSecure: boolean;

  // authMode === 'skip' 时使用的默认身份（仍优先读取网关 Header）
  skipUserId: string;
  skipUsername: string;
  skipDisplayName: string;
  skipRoles: string[];
}

function splitCsv(value: string | undefined, fallback: string[]): string[] {
  if (!value?.trim()) return fallback;
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function getSsoSettingsFilePath(): string {
  const envPath = process.env.SSO_SETTINGS_FILE?.trim();
  if (envPath) return resolve(envPath);
  return resolve(process.cwd(), 'data/sso-settings.json');
}

function getEnvDefaultSettings(): SsoRuntimeSettings {
  const isProd = process.env.NODE_ENV === 'production';
  const issuerUrl = (process.env.OIDC_ISSUER_URL ?? '').trim().replace(/\/+$/, '');
  const clientId = (process.env.OIDC_CLIENT_ID ?? '').trim();
  const redirectUri = (process.env.OIDC_REDIRECT_URI ?? '').trim();
  const oidcEnvReady = Boolean(issuerUrl && clientId && redirectUri);

  const rawMode = (process.env.SSO_AUTH_MODE ?? '').trim().toLowerCase();
  let authMode: SsoAuthMode;
  if (rawMode === 'oidc' || rawMode === 'gateway' || rawMode === 'skip') {
    authMode = rawMode;
  } else if (oidcEnvReady) {
    authMode = 'oidc';
  } else if (!isProd && process.env.LOCAL_STANDALONE === 'true' && process.env.DEV_SSO_BYPASS !== 'false') {
    authMode = 'skip';
  } else {
    authMode = 'gateway';
  }

  const rawAction = (process.env.SSO_ON_401_ACTION ?? '').trim().toLowerCase();
  const on401Action: UnauthorizedAction =
    rawAction === 'redirect-login' || rawAction === 'redirect-logout' || rawAction === 'reload'
      ? rawAction
      : authMode === 'gateway'
        ? 'redirect-logout'
        : 'redirect-login';

  const ttlRaw = Number(process.env.SSO_SESSION_TTL_SECONDS ?? '28800');
  const sessionTtlSeconds = Number.isFinite(ttlRaw) && ttlRaw >= 300 ? Math.floor(ttlRaw) : 28_800;

  return {
    authMode,
    autoRedirectToSso: process.env.SSO_AUTO_REDIRECT === 'true',
    on401Action,
    unauthorizedRedirectUrl: (process.env.SSO_UNAUTHORIZED_REDIRECT_URL ?? '').trim(),
    gatewayLogoutUrl: (process.env.SSO_GATEWAY_LOGOUT_URL ?? '').trim(),
    issuerUrl,
    clientId,
    clientSecret: (process.env.OIDC_CLIENT_SECRET ?? '').trim(),
    redirectUri,
    frontendUrl: (process.env.SSO_FRONTEND_URL ?? '/chat').trim(),
    scopes: (process.env.OIDC_SCOPES ?? 'openid profile email').trim(),
    adminGroups: splitCsv(process.env.OIDC_ADMIN_GROUPS, [
      'admin',
      'platform-admin',
      'agent-admin',
      'Domain Admins',
    ]),
    operatorGroups: splitCsv(process.env.OIDC_OPERATOR_GROUPS, ['operator', 'agent-operator']),
    sessionTtlSeconds,
    cookieSecure:
      process.env.SSO_COOKIE_SECURE !== undefined
        ? process.env.SSO_COOKIE_SECURE === 'true'
        : isProd,
    skipUserId: (process.env.SSO_SKIP_USER_ID || process.env.DEV_SSO_USER_ID || 'gateway-admin').trim(),
    skipUsername: (process.env.SSO_SKIP_USERNAME || process.env.DEV_SSO_USERNAME || 'admin').trim(),
    skipDisplayName: (
      process.env.SSO_SKIP_DISPLAY_NAME ||
      process.env.DEV_SSO_DISPLAY_NAME ||
      '内网直通管理员'
    ).trim(),
    skipRoles: splitCsv(process.env.SSO_SKIP_ROLES || process.env.DEV_SSO_ROLES, ['admin', 'user']),
  };
}

export function loadSsoRuntimeSettings(): SsoRuntimeSettings {
  const defaults = getEnvDefaultSettings();
  const filePath = getSsoSettingsFilePath();
  if (!existsSync(filePath)) return defaults;

  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SsoRuntimeSettings>;
    return {
      ...defaults,
      ...parsed,
      issuerUrl: (parsed.issuerUrl ?? defaults.issuerUrl).trim().replace(/\/+$/, ''),
      adminGroups: Array.isArray(parsed.adminGroups) ? parsed.adminGroups : defaults.adminGroups,
      operatorGroups: Array.isArray(parsed.operatorGroups)
        ? parsed.operatorGroups
        : defaults.operatorGroups,
      skipRoles: Array.isArray(parsed.skipRoles) ? parsed.skipRoles : defaults.skipRoles,
    };
  } catch {
    return defaults;
  }
}

export function saveSsoRuntimeSettings(
  patch: Partial<SsoRuntimeSettings>,
): SsoRuntimeSettings {
  const current = loadSsoRuntimeSettings();
  const next: SsoRuntimeSettings = {
    ...current,
    ...patch,
    issuerUrl: (patch.issuerUrl ?? current.issuerUrl).trim().replace(/\/+$/, ''),
    clientSecret:
      patch.clientSecret !== undefined && patch.clientSecret !== ''
        ? patch.clientSecret.trim()
        : patch.clientSecret === ''
          ? ''
          : current.clientSecret,
  };

  const filePath = getSsoSettingsFilePath();
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function isOidcReady(settings: SsoRuntimeSettings): boolean {
  return Boolean(settings.issuerUrl && settings.clientId && settings.redirectUri);
}
