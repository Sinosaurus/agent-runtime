import { Injectable } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import type { AuthenticatedUser, IdentityActorType } from './current-user';

export type IdentityHeaders = Readonly<Record<string, string | string[] | undefined>>;
export type RawHeaders = readonly string[] | undefined;

export type GatewayIdentityResolution =
  | { status: 'absent' }
  | { status: 'invalid'; reason: string }
  | { status: 'resolved'; user: AuthenticatedUser };

const MAX_IDENTITY_VALUE_LENGTH = 512;
const ACTOR_TYPES = new Set<IdentityActorType>(['user', 'service', 'system']);
const containsControlCharacter = (value: string): boolean =>
  Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });

@Injectable()
export class GatewayIdentityResolver {
  constructor(private readonly appConfig: AppConfigService) {}

  resolve(headers: IdentityHeaders, rawHeaders?: RawHeaders): GatewayIdentityResolution {
    const names = this.appConfig.current.auth.gatewayHeaders;
    const identityNames = Object.values(names);
    const presentNames = identityNames.filter((name) => headers[name] !== undefined);
    if (presentNames.length === 0) return { status: 'absent' };

    // 只要出现任意身份 Header，就必须把整组 Header 当作网关声明严格校验，不能降级到 Token。
    const values = new Map<string, string>();
    for (const name of presentNames) {
      if (hasDuplicateHeader(rawHeaders, name)) {
        return { status: 'invalid', reason: `Duplicate ${name}` };
      }
      const result = this.header(headers, name);
      if (!result.valid) return { status: 'invalid', reason: result.reason };
      values.set(name, result.value);
    }

    const id = values.get(names.userId);
    if (!id) return { status: 'invalid', reason: `Missing ${names.userId}` };
    for (const name of [names.userId, names.tenantId, names.organizationId, names.actorType]) {
      if (values.get(name)?.includes(',')) {
        return { status: 'invalid', reason: `Invalid ${name}` };
      }
    }

    const actorTypeValue = values.get(names.actorType) ?? 'user';
    if (!ACTOR_TYPES.has(actorTypeValue as IdentityActorType)) {
      return { status: 'invalid', reason: `Invalid ${names.actorType}` };
    }

    const rolesValue = values.get(names.roles);
    const roles = rolesValue
      ? rolesValue
          .split(',')
          .map((role) => role.trim())
          .filter(Boolean)
      : [];

    return {
      status: 'resolved',
      user: {
        id,
        username: values.get(names.username),
        roles,
        tenantId: values.get(names.tenantId),
        organizationId: values.get(names.organizationId),
        actorType: actorTypeValue as IdentityActorType,
        source: 'gateway',
      },
    };
  }

  private header(
    headers: IdentityHeaders,
    name: string,
  ): { valid: true; value: string } | { valid: false; reason: string } {
    const raw = headers[name];
    if (Array.isArray(raw)) return { valid: false, reason: `Duplicate ${name}` };
    if (typeof raw !== 'string') return { valid: false, reason: `Invalid ${name}` };

    const value = raw.trim();
    if (
      value.length === 0 ||
      value.length > MAX_IDENTITY_VALUE_LENGTH ||
      containsControlCharacter(value)
    ) {
      return { valid: false, reason: `Invalid ${name}` };
    }
    return { valid: true, value };
  }
}

export function hasDuplicateHeader(rawHeaders: RawHeaders, name: string): boolean {
  // Node 的 headers 对象可能已合并重复值，因此使用 rawHeaders 检测请求走私式重复字段。
  if (!rawHeaders) return false;
  let occurrences = 0;
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === name) occurrences += 1;
    if (occurrences > 1) return true;
  }
  return false;
}
