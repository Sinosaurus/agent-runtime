import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IdentityResolutionError, IdentityResolver } from './identity.resolver';
import { IS_PUBLIC_KEY } from './public.decorator';
import type { AuthenticatedUser } from './current-user';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly identity: IdentityResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      id?: string;
      rawHeaders?: string[];
      user?: AuthenticatedUser;
    }>();

    try {
      request.user = await this.identity.resolve(request.headers, request.id, request.rawHeaders);
      return true;
    } catch (error) {
      if (error instanceof IdentityResolutionError) {
        if (error.reason === 'identity-provider-unavailable') {
          throw new ServiceUnavailableException('Authentication service is unavailable', {
            cause: error,
          });
        }
        const message =
          error.reason === 'invalid-gateway-identity'
            ? 'Invalid gateway identity'
            : error.reason === 'missing-identity'
              ? 'Missing identity'
              : 'Invalid bearer token';
        throw new UnauthorizedException(message, { cause: error });
      }
      throw new ServiceUnavailableException('Authentication service is unavailable', {
        cause: error,
      });
    }
  }
}
