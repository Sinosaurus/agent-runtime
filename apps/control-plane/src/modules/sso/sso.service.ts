import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import {
  signSsoSessionToken,
  SSO_SESSION_COOKIE_NAME,
  type SsoSessionPayload,
} from '@nova-cbb/platform-http';
import {
  isOidcConfigured,
  loadSsoClientConfig,
  updateSsoClientConfig,
  type SsoClientConfig,
} from './sso.config';

export const SSO_STATE_COOKIE_NAME = 'nova_oidc_state';

interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
}

interface OidcStatePayload {
  state: string;
  codeVerifier: string;
  returnTo: string;
  exp: number;
}

interface OidcTokenResponse {
  access_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
}

@Injectable()
export class SsoService {
  private discoveryCache?: { issuer: string; doc: OidcDiscoveryDocument; fetchedAt: number };

  getConfig(): SsoClientConfig {
    return loadSsoClientConfig();
  }

  getPublicClientInfo() {
    const config = this.getConfig();
    const oidcEnabled = config.authMode === 'oidc' && isOidcConfigured(config);
    return {
      mode: config.authMode,
      skipLoginPage: config.authMode === 'gateway' || config.authMode === 'skip',
      autoRedirectToSso: config.autoRedirectToSso,
      oidcEnabled,
      issuerUrl: isOidcConfigured(config) ? config.issuerUrl : undefined,
      loginUrl: oidcEnabled ? '/api/sso/login' : undefined,
      logoutUrl: '/api/sso/logout',
      on401Action: config.on401Action,
      unauthorizedRedirectUrl: config.unauthorizedRedirectUrl || undefined,
      gatewayLogoutUrl: config.gatewayLogoutUrl || undefined,
    };
  }

  getEditableSettings() {
    const config = this.getConfig();
    const { clientSecret, ...rest } = config;
    return {
      ...rest,
      hasClientSecret: Boolean(clientSecret),
    };
  }

  updateSettings(patch: Partial<SsoClientConfig>) {
    this.discoveryCache = undefined;
    const saved = updateSsoClientConfig(patch);
    const { clientSecret, ...rest } = saved;
    return {
      ...rest,
      hasClientSecret: Boolean(clientSecret),
    };
  }

  async testDiscovery(issuerUrl?: string) {
    const target = (issuerUrl || this.getConfig().issuerUrl).trim().replace(/\/+$/, '');
    if (!target) {
      throw new BadRequestException('请先填写独立 SSO 的 Issuer URL');
    }
    this.discoveryCache = undefined;
    const doc = await this.fetchDiscovery(target);
    return {
      ok: true,
      issuer: doc.issuer,
      authorizationEndpoint: doc.authorization_endpoint,
      tokenEndpoint: doc.token_endpoint,
      userinfoEndpoint: doc.userinfo_endpoint,
      endSessionEndpoint: doc.end_session_endpoint,
    };
  }

  async createAuthorizationRedirect(returnTo?: string): Promise<{
    authorizationUrl: string;
    stateCookieValue: string;
  }> {
    const config = this.getConfig();
    if (!isOidcConfigured(config)) {
      throw new BadRequestException(
        'Independent SSO (OIDC) is not configured. Set OIDC_ISSUER_URL, OIDC_CLIENT_ID, and OIDC_REDIRECT_URI.',
      );
    }

    const discovery = await this.fetchDiscovery(config.issuerUrl);
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

    const safeReturnTo = this.sanitizeReturnTo(returnTo, config.frontendUrl);
    const statePayload: OidcStatePayload = {
      state,
      codeVerifier,
      returnTo: safeReturnTo,
      exp: Math.floor(Date.now() / 1000) + 600,
    };

    const url = new URL(discovery.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', config.clientId);
    url.searchParams.set('redirect_uri', config.redirectUri);
    url.searchParams.set('scope', config.scopes);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return {
      authorizationUrl: url.toString(),
      stateCookieValue: this.signState(statePayload),
    };
  }

  async completeCallback(
    code: string,
    state: string,
    signedStateCookie: string | undefined,
  ): Promise<{ sessionToken: string; returnTo: string; cookieName: string; maxAgeMs: number }> {
    const config = this.getConfig();
    if (!isOidcConfigured(config)) {
      throw new BadRequestException('Independent SSO (OIDC) is not configured.');
    }

    const savedState = signedStateCookie ? this.verifyState(signedStateCookie) : undefined;
    if (!savedState || savedState.state !== state) {
      throw new BadRequestException('Invalid or expired OIDC state parameter.');
    }

    const discovery = await this.fetchDiscovery(config.issuerUrl);
    const tokenParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: config.redirectUri,
      client_id: config.clientId,
      code_verifier: savedState.codeVerifier,
    });
    if (config.clientSecret) {
      tokenParams.set('client_secret', config.clientSecret);
    }

    const tokenRes = await fetch(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: tokenParams.toString(),
    });
    if (!tokenRes.ok) {
      const text = await tokenRes.text().catch(() => '');
      throw new BadGatewayException(`SSO token exchange failed (${tokenRes.status}): ${text.slice(0, 200)}`);
    }
    const tokens = (await tokenRes.json()) as OidcTokenResponse;

    const idClaims = tokens.id_token ? this.decodeJwtPayload(tokens.id_token) : {};
    let userinfoClaims: Record<string, unknown> = {};
    if (discovery.userinfo_endpoint && tokens.access_token) {
      const uiRes = await fetch(discovery.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' },
      });
      if (uiRes.ok) {
        userinfoClaims = (await uiRes.json()) as Record<string, unknown>;
      }
    }

    const claims = { ...idClaims, ...userinfoClaims };
    const sub = String(claims.sub ?? claims.preferred_username ?? '').trim();
    if (!sub) {
      throw new BadGatewayException('SSO provider did not return a valid subject (sub) claim.');
    }

    const username =
      this.pickString(claims, ['preferred_username', 'upn', 'sAMAccountName', 'uid', 'email']) ??
      sub;
    const displayName =
      this.pickString(claims, ['name', 'display_name', 'given_name', 'preferred_username']) ??
      username;
    const email = this.pickString(claims, ['email']);
    const tenantId = this.pickString(claims, ['tenant_id', 'tid', 'org_id']) ?? 'default';
    const roles = this.mapRolesFromClaims(claims, config);

    const sessionPayload: Omit<SsoSessionPayload, 'exp'> = {
      sub,
      username,
      displayName,
      email,
      roles,
      tenantId,
      idToken: tokens.id_token,
    };

    const sessionToken = signSsoSessionToken(sessionPayload, config.sessionTtlSeconds);
    return {
      sessionToken,
      returnTo: savedState.returnTo,
      cookieName: SSO_SESSION_COOKIE_NAME,
      maxAgeMs: config.sessionTtlSeconds * 1000,
    };
  }

  async buildLogoutUrl(idToken?: string): Promise<string | undefined> {
    const config = this.getConfig();
    if (!isOidcConfigured(config)) return undefined;
    try {
      const discovery = await this.fetchDiscovery(config.issuerUrl);
      if (!discovery.end_session_endpoint) return undefined;
      const url = new URL(discovery.end_session_endpoint);
      url.searchParams.set('post_logout_redirect_uri', config.frontendUrl);
      if (idToken) url.searchParams.set('id_token_hint', idToken);
      return url.toString();
    } catch {
      return undefined;
    }
  }

  private async fetchDiscovery(issuerUrl: string): Promise<OidcDiscoveryDocument> {
    const now = Date.now();
    if (
      this.discoveryCache &&
      this.discoveryCache.issuer === issuerUrl &&
      now - this.discoveryCache.fetchedAt < 10 * 60_000
    ) {
      return this.discoveryCache.doc;
    }

    const discoveryUrl = `${issuerUrl}/.well-known/openid-configuration`;
    const res = await fetch(discoveryUrl, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      throw new BadGatewayException(
        `Failed to load OIDC discovery document from ${discoveryUrl} (${res.status})`,
      );
    }
    const doc = (await res.json()) as OidcDiscoveryDocument;
    if (!doc.authorization_endpoint || !doc.token_endpoint) {
      throw new BadGatewayException('Invalid OIDC discovery document: missing endpoints.');
    }
    this.discoveryCache = { issuer: issuerUrl, doc, fetchedAt: now };
    return doc;
  }

  /**
   * 将独立 SSO（含 LDAP 联邦同步的 groups/roles）映射为平台标准角色：admin / operator / user。
   */
  private mapRolesFromClaims(claims: Record<string, unknown>, config: SsoClientConfig): string[] {
    const rawGroups = new Set<string>();
    const addList = (value: unknown) => {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item.trim()) {
            const normalized = item.trim().replace(/^\/+/, '');
            rawGroups.add(normalized);
            // 兼容 LDAP DN（例如 CN=agent-admin,OU=Groups,DC=corp,DC=local）
            const cnMatch = /^CN=([^,]+)/i.exec(normalized);
            if (cnMatch?.[1]) rawGroups.add(cnMatch[1].trim());
          }
        }
      }
    };

    addList(claims.groups);
    addList(claims.roles);
    addList(claims.memberOf);
    const realmAccess = claims.realm_access as { roles?: unknown } | undefined;
    addList(realmAccess?.roles);

    const lowered = new Set(Array.from(rawGroups).map((g) => g.toLowerCase()));
    const mapped = new Set<string>(['user']);

    if (config.adminGroups.some((g) => lowered.has(g.toLowerCase()))) {
      mapped.add('admin');
      mapped.add('operator');
    } else if (config.operatorGroups.some((g) => lowered.has(g.toLowerCase()))) {
      mapped.add('operator');
    }

    return Array.from(mapped);
  }

  private pickString(claims: Record<string, unknown>, keys: string[]): string | undefined {
    for (const key of keys) {
      const value = claims[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  }

  private decodeJwtPayload(token: string): Record<string, unknown> {
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) return {};
    try {
      return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      return {};
    }
  }

  private sanitizeReturnTo(returnTo: string | undefined, fallback: string): string {
    if (!returnTo?.trim()) return fallback;
    const trimmed = returnTo.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    if (fallback.startsWith('http') && trimmed.startsWith(fallback)) return trimmed;
    return fallback;
  }

  private getStateSecret(): string {
    return (
      process.env.SSO_SESSION_SECRET?.trim() ||
      process.env.JWT_SECRET?.trim() ||
      'nova-dev-sso-session-secret-change-in-production'
    );
  }

  private signState(payload: OidcStatePayload): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.getStateSecret()).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifyState(cookieValue: string): OidcStatePayload | undefined {
    const [encoded, sig] = cookieValue.split('.');
    if (!encoded || !sig) return undefined;
    const expected = createHmac('sha256', this.getStateSecret()).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return undefined;
    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as OidcStatePayload;
      if (parsed.exp <= Math.floor(Date.now() / 1000)) return undefined;
      return parsed;
    } catch {
      return undefined;
    }
  }
}
