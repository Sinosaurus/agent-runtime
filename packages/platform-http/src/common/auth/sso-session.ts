import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AuthenticatedUser } from './current-user';

export const SSO_SESSION_COOKIE_NAME = 'nova_sso_session';

export interface SsoSessionPayload {
  sub: string;
  username?: string;
  displayName?: string;
  email?: string;
  roles: string[];
  tenantId?: string;
  organizationId?: string;
  idToken?: string;
  exp: number;
}

const DEV_DEFAULT_SESSION_SECRET = 'nova-dev-sso-session-secret-change-in-production';

function isPlaceholderSecret(secret: string): boolean {
  return (
    !secret ||
    secret === DEV_DEFAULT_SESSION_SECRET ||
    /^(replace-with-|changeme|default-secret)/i.test(secret)
  );
}

function getSessionSecret(): string {
  const secret = process.env.SSO_SESSION_SECRET?.trim() || process.env.JWT_SECRET?.trim();
  if (secret && !isPlaceholderSecret(secret)) {
    return secret;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'SSO_SESSION_SECRET or JWT_SECRET must be set to a strong non-placeholder value in production.',
    );
  }
  return secret || DEV_DEFAULT_SESSION_SECRET;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signSsoSessionToken(payload: Omit<SsoSessionPayload, 'exp'>, ttlSeconds = 28_800): string {
  const fullPayload: SsoSessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `sso.${encoded}.${signature}`;
}

export function verifySsoSessionToken(token: string): SsoSessionPayload | undefined {
  if (!token.startsWith('sso.')) return undefined;
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  const [, encoded, providedSig] = parts;
  if (!encoded || !providedSig) return undefined;

  const expectedSig = createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const providedBuf = Buffer.from(providedSig);
  const expectedBuf = Buffer.from(expectedSig);
  if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded)) as SsoSessionPayload;
    if (!parsed.sub || typeof parsed.exp !== 'number') return undefined;
    if (parsed.exp <= Math.floor(Date.now() / 1000)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function parseCookieHeader(cookieHeader: string | string[] | undefined): Record<string, string> {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  if (!raw) return {};
  const result: Record<string, string> = {};
  for (const segment of raw.split(';')) {
    const idx = segment.indexOf('=');
    if (idx <= 0) continue;
    const key = segment.slice(0, idx).trim();
    const value = segment.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(value);
      } catch {
        result[key] = value;
      }
    }
  }
  return result;
}

export function ssoSessionToUser(payload: SsoSessionPayload): AuthenticatedUser {
  return {
    id: payload.sub,
    username: payload.username ?? payload.displayName ?? payload.sub,
    displayName: payload.displayName,
    email: payload.email,
    roles: Array.isArray(payload.roles) ? payload.roles : [],
    tenantId: payload.tenantId,
    organizationId: payload.organizationId,
    actorType: 'user',
    source: 'oidc-session',
  };
}
