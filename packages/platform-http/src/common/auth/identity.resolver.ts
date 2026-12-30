import { Injectable } from '@nestjs/common';
import { AuthServiceClient, ServiceClientError } from '@nova-cbb/service-clients';
import type { AuthenticatedUser } from './current-user';
import {
  GatewayIdentityResolver,
  hasDuplicateHeader,
  type IdentityHeaders,
  type RawHeaders,
} from './gateway-identity.resolver';
import { loadSsoRuntimeSettings } from './sso-runtime-config';
import {
  parseCookieHeader,
  SSO_SESSION_COOKIE_NAME,
  ssoSessionToUser,
  verifySsoSessionToken,
} from './sso-session';

export type IdentityResolutionFailure =
  | 'invalid-gateway-identity'
  | 'missing-identity'
  | 'invalid-token'
  | 'identity-provider-unavailable';

export class IdentityResolutionError extends Error {
  constructor(
    readonly reason: IdentityResolutionFailure,
    options: ErrorOptions & { detail?: string } = {},
  ) {
    super(options.detail ?? reason, options);
    this.name = IdentityResolutionError.name;
  }
}

@Injectable()
export class IdentityResolver {
  constructor(
    private readonly gateway: GatewayIdentityResolver,
    private readonly authClient: AuthServiceClient,
  ) {}

  async resolve(
    headers: IdentityHeaders,
    requestId?: string,
    rawHeaders?: RawHeaders,
  ): Promise<AuthenticatedUser> {
    // 生产与非生产使用同一条无感路径：完整网关身份优先，完全缺失时才回源 Sirius。
    const gateway = this.gateway.resolve(headers, rawHeaders);
    if (gateway.status === 'resolved') return gateway.user;
    if (gateway.status === 'invalid') {
      throw new IdentityResolutionError('invalid-gateway-identity', { detail: gateway.reason });
    }

    // 2. 独立 SSO (OIDC RP) 签发的 HttpOnly 会话 Cookie
    const cookies = parseCookieHeader(headers.cookie);
    const cookieToken = cookies[SSO_SESSION_COOKIE_NAME];
    if (cookieToken) {
      const payload = verifySsoSessionToken(cookieToken);
      if (payload) return ssoSessionToUser(payload);
    }

    // 3. Bearer Token（支持 OIDC Session Token 或回源 Sirius）
    if (headers.authorization !== undefined) {
      if (hasDuplicateHeader(rawHeaders, 'authorization')) {
        throw new IdentityResolutionError('invalid-token');
      }
      const authorization = this.bearer(headers.authorization);
      if (!authorization) throw new IdentityResolutionError('invalid-token');
      const rawBearer = authorization.replace(/^Bearer\s+/i, '').trim();
      if (rawBearer.startsWith('sso.')) {
        const payload = verifySsoSessionToken(rawBearer);
        if (!payload) throw new IdentityResolutionError('invalid-token');
        return ssoSessionToUser(payload);
      }
      return this.resolveFromToken(authorization, requestId);
    }

    // 4. 支持在界面或 ConfigMap 中显式配置「跳过登录（skip）」模式（网关直通/本地联调）
    const ssoSettings = loadSsoRuntimeSettings();
    if (ssoSettings.authMode === 'skip') {
      return {
        id: ssoSettings.skipUserId,
        username: ssoSettings.skipUsername,
        displayName: ssoSettings.skipDisplayName,
        roles: ssoSettings.skipRoles,
        tenantId: 'default',
        actorType: 'user',
        source: 'dev-standalone',
      };
    }

    throw new IdentityResolutionError('missing-identity');
  }

  async resolveFromToken(authorization: string, requestId?: string): Promise<AuthenticatedUser> {
    const normalizedAuthorization = this.bearer(authorization);
    if (!normalizedAuthorization) throw new IdentityResolutionError('invalid-token');

    try {
      const principal = await this.authClient.verify(normalizedAuthorization, requestId);
      return {
        ...principal,
        roles: principal.roles ?? [],
        actorType: principal.actorType ?? 'user',
        source: 'sirius-token',
      };
    } catch (error) {
      if (error instanceof ServiceClientError && [401, 403].includes(error.status ?? 0)) {
        throw new IdentityResolutionError('invalid-token', { cause: error });
      }
      throw new IdentityResolutionError('identity-provider-unavailable', { cause: error });
    }
  }

  system(id: string, username?: string): AuthenticatedUser {
    // 异步任务没有入站请求时必须显式建立 system actor，避免伪装成人类用户。
    const normalizedId = id.trim();
    const containsControlCharacter = Array.from(normalizedId).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    });
    if (!normalizedId || normalizedId.length > 512 || containsControlCharacter) {
      throw new TypeError('Invalid system actor id');
    }
    return {
      id: normalizedId,
      username: username?.trim() || undefined,
      roles: [],
      actorType: 'system',
      source: 'system',
    };
  }

  private bearer(value: string | string[] | undefined): string | undefined {
    return typeof value === 'string' && /^Bearer\s+\S+$/i.test(value.trim())
      ? value.trim()
      : undefined;
  }
}
