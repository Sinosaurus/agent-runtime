import { Injectable } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import { ServiceHttpClient } from './service-http.client';

export interface AuthPrincipal {
  id: string;
  username?: string;
  roles?: string[];
  tenantId?: string;
  organizationId?: string;
  actorType?: 'user' | 'service' | 'system';
}

interface AuthPrincipalPayload extends Omit<AuthPrincipal, 'roles'> {
  roles?: Array<string | number>;
}

const ACTOR_TYPES = new Set<AuthPrincipal['actorType']>(['user', 'service', 'system']);
const containsControlCharacter = (value: string): boolean =>
  Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
const optionalString = (value: unknown): value is string | undefined =>
  value === undefined ||
  (typeof value === 'string' && value.length <= 512 && !containsControlCharacter(value));
const validRoles = (roles: unknown): roles is Array<string | number> | undefined =>
  roles === undefined ||
  (Array.isArray(roles) &&
    roles.length <= 100 &&
    roles.every((role) => {
      if (typeof role === 'number') return Number.isFinite(role);
      if (typeof role !== 'string') return false;
      const normalized = role.trim();
      return (
        normalized.length > 0 && normalized.length <= 128 && !containsControlCharacter(normalized)
      );
    }));

function isAuthPrincipal(payload: unknown): payload is AuthPrincipalPayload {
  if (typeof payload !== 'object' || payload === null) return false;
  const principal = payload as Partial<AuthPrincipalPayload>;
  return (
    typeof principal.id === 'string' &&
    principal.id.trim().length > 0 &&
    principal.id.length <= 512 &&
    optionalString(principal.username) &&
    optionalString(principal.tenantId) &&
    optionalString(principal.organizationId) &&
    validRoles(principal.roles) &&
    (principal.actorType === undefined || ACTOR_TYPES.has(principal.actorType))
  );
}

@Injectable()
export class AuthServiceClient {
  constructor(
    private readonly config: AppConfigService,
    private readonly http: ServiceHttpClient,
  ) {}

  async verify(authorization: string, requestId?: string): Promise<AuthPrincipal> {
    const config = this.config.current.auth;
    const principal = await this.http.request<AuthPrincipalPayload>({
      service: 'auth-service',
      baseUrl: config.baseUrl,
      path: config.verifyPath,
      timeoutMs: config.timeoutMs,
      method: 'POST',
      context: { authorization, requestId },
      validateResponse: isAuthPrincipal,
    });

    return {
      id: principal.id.trim(),
      username: principal.username?.trim() || undefined,
      tenantId: principal.tenantId?.trim() || undefined,
      organizationId: principal.organizationId?.trim() || undefined,
      roles: (principal.roles ?? []).map(String).map((role) => role.trim()),
      actorType: principal.actorType,
    };
  }
}
