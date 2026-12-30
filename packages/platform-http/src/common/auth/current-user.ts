import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

export type IdentityActorType = 'user' | 'service' | 'system';
export type IdentitySource =
  | 'gateway'
  | 'oidc-session'
  | 'sirius-token'
  | 'dev-standalone'
  | 'system';

export interface AuthenticatedUser {
  id: string;
  username?: string;
  displayName?: string;
  email?: string;
  roles: string[];
  tenantId?: string;
  organizationId?: string;
  actorType: IdentityActorType;
  source: IdentitySource;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser | undefined =>
    context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>().user,
);

/** Preferred semantic alias for new business modules. */
export const CurrentActor = CurrentUser;
