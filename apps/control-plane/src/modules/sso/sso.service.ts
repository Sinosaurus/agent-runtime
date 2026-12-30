import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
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

const OIDC_HTTP_TIMEOUT_MS = 8_000;
const JWKS_CACHE_TTL_MS = 10 * 60_000;

interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  end_session_endpoint?: string;
  jwks_uri?: string;
}

interface JwkEntry {
  kty?: string;
  kid?: string;
  alg?: string;
  use?: string;
  [key: string]: unknown;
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

const JWT_ALG_TO_HASH: Record<string, { hash: string; isRsaPss?: boolean; isEc?: boolean }> = {
  RS256: { hash: 'RSA-SHA256' },
  RS384: { hash: 'RSA-SHA384' },
  RS512: { hash: 'RSA-SHA512' },
  PS256: { hash: 'sha256', isRsaPss: true },
  PS384: { hash: 'sha384', isRsaPss: true },
  PS512: { hash: 'sha512', isRsaPss: true },
  ES256: { hash: 'sha256', isEc: true },
  ES384: { hash: 'sha384', isEc: true },
  ES512: { hash: 'sha512', isEc: true },
};

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
]);

@Injectable()
export class SsoService {
  private discoveryCache?: { issuer: string; doc: OidcDiscoveryDocument; fetchedAt: number };
  private jwksCache?: { uri: string; keys: JwkEntry[]; fetchedAt: number };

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
    this.jwksCache = undefined;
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
    this.validateIssuerUrl(target);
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
      signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS),
    });
    if (!tokenRes.ok) {
      const text = await tokenRes.text().catch(() => '');
      throw new BadGatewayException(`SSO token exchange failed (${tokenRes.status}): ${text.slice(0, 200)}`);
    }
    const tokens = (await tokenRes.json()) as OidcTokenResponse;

    let idClaims: Record<string, unknown> = {};
    if (tokens.id_token) {
      idClaims = await this.verifyIdToken(tokens.id_token, discovery, config.clientId);
    }

    let userinfoClaims: Record<string, unknown> = {};
    if (discovery.userinfo_endpoint && tokens.access_token) {
      const uiRes = await fetch(discovery.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS),
      });
      if (uiRes.ok) {
        userinfoClaims = (await uiRes.json()) as Record<string, unknown>;
      }
    }

    if (
      typeof idClaims.sub === 'string' &&
      typeof userinfoClaims.sub === 'string' &&
      idClaims.sub !== userinfoClaims.sub
    ) {
      throw new BadGatewayException('OIDC subject mismatch between id_token and userinfo.');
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

  private validateIssuerUrl(rawUrl: string): void {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new BadRequestException('Invalid OIDC Issuer URL format.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('OIDC Issuer URL must use http or https protocol.');
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (BLOCKED_METADATA_HOSTS.has(host)) {
      throw new BadRequestException('OIDC Issuer URL cannot target cloud metadata endpoints.');
    }
  }

  private async fetchDiscovery(issuerUrl: string): Promise<OidcDiscoveryDocument> {
    this.validateIssuerUrl(issuerUrl);
    const now = Date.now();
    if (
      this.discoveryCache &&
      this.discoveryCache.issuer === issuerUrl &&
      now - this.discoveryCache.fetchedAt < 10 * 60_000
    ) {
      return this.discoveryCache.doc;
    }

    const discoveryUrl = `${issuerUrl}/.well-known/openid-configuration`;
    const res = await fetch(discoveryUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS),
    });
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

  private async fetchJwks(jwksUri: string, forceRefresh = false): Promise<JwkEntry[]> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.jwksCache &&
      this.jwksCache.uri === jwksUri &&
      now - this.jwksCache.fetchedAt < JWKS_CACHE_TTL_MS
    ) {
      return this.jwksCache.keys;
    }
    const res = await fetch(jwksUri, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(OIDC_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new BadGatewayException(`Failed to fetch OIDC JWKS from ${jwksUri} (${res.status})`);
    }
    const json = (await res.json()) as { keys?: JwkEntry[] };
    const keys = Array.isArray(json.keys) ? json.keys : [];
    this.jwksCache = { uri: jwksUri, keys, fetchedAt: now };
    return keys;
  }

  /**
   * 使用 IdP JWKS 对 id_token 做密码学签名校验与标准声明校验（iss / aud / exp / nbf）。
   */
  private async verifyIdToken(
    token: string,
    discovery: OidcDiscoveryDocument,
    expectedClientId: string,
  ): Promise<Record<string, unknown>> {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new BadGatewayException('Invalid OIDC id_token format.');
    }

    let header: { alg?: string; kid?: string };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
        alg?: string;
        kid?: string;
      };
      payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      throw new BadGatewayException('Failed to parse OIDC id_token.');
    }

    const alg = header.alg ?? '';
    const algSpec = JWT_ALG_TO_HASH[alg];
    if (!algSpec) {
      throw new BadGatewayException(`Unsupported OIDC id_token signing algorithm: ${alg || 'none'}`);
    }

    if (!discovery.jwks_uri) {
      throw new BadGatewayException('OIDC discovery document missing jwks_uri for id_token verification.');
    }

    let keys = await this.fetchJwks(discovery.jwks_uri, false);
    let matchedKey = keys.find(
      (k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === 'sig'),
    );
    if (!matchedKey && header.kid) {
      keys = await this.fetchJwks(discovery.jwks_uri, true);
      matchedKey = keys.find((k) => k.kid === header.kid && (!k.use || k.use === 'sig'));
    }
    if (!matchedKey) {
      throw new BadGatewayException(`No matching JWKS key found for id_token kid="${header.kid ?? ''}".`);
    }

    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = Buffer.from(parts[2], 'base64url');
    const publicKey = createPublicKey({ key: matchedKey, format: 'jwk' });

    let verified = false;
    if (algSpec.isRsaPss) {
      verified = cryptoVerify(
        algSpec.hash,
        signingInput,
        { key: publicKey, padding: 6 /* RSA_PKCS1_PSS_PADDING */, saltLength: -1 },
        signature,
      );
    } else if (algSpec.isEc) {
      verified = cryptoVerify(
        algSpec.hash,
        signingInput,
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );
    } else {
      verified = cryptoVerify(algSpec.hash, signingInput, publicKey, signature);
    }

    if (!verified) {
      throw new BadGatewayException('OIDC id_token signature verification failed.');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const clockSkewSec = 60;
    if (typeof payload.exp === 'number' && payload.exp + clockSkewSec < nowSec) {
      throw new BadGatewayException('OIDC id_token has expired.');
    }
    if (typeof payload.nbf === 'number' && payload.nbf - clockSkewSec > nowSec) {
      throw new BadGatewayException('OIDC id_token is not yet valid.');
    }
    if (discovery.issuer && payload.iss && String(payload.iss) !== discovery.issuer) {
      throw new BadGatewayException('OIDC id_token issuer mismatch.');
    }
    const aud = payload.aud;
    const audMatched = Array.isArray(aud)
      ? aud.includes(expectedClientId)
      : aud === expectedClientId;
    if (expectedClientId && aud !== undefined && !audMatched) {
      throw new BadGatewayException('OIDC id_token audience mismatch.');
    }

    return payload;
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

  private sanitizeReturnTo(returnTo: string | undefined, fallback: string): string {
    if (!returnTo?.trim()) return fallback;
    const trimmed = returnTo.trim();
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    if (fallback.startsWith('http') && trimmed.startsWith(fallback)) return trimmed;
    return fallback;
  }

  private getStateSecret(): string {
    const secret = process.env.SSO_SESSION_SECRET?.trim() || process.env.JWT_SECRET?.trim();
    if (secret) return secret;
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'SSO_SESSION_SECRET or JWT_SECRET must be set in production to sign OIDC state cookies.',
      );
    }
    return 'nova-dev-sso-session-secret-change-in-production';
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
