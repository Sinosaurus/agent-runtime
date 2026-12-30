import {
  type ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '../common/auth/auth.guard';
import { IdentityResolutionError, type IdentityResolver } from '../common/auth/identity.resolver';

function createContext(headers: Record<string, string> = {}) {
  const request = { headers, id: 'request-1', rawHeaders: Object.entries(headers).flat() };
  return {
    request,
    executionContext: {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext,
  };
}

describe('AuthGuard', () => {
  const reflector = { getAllAndOverride: jest.fn(() => false) } as unknown as Reflector;
  const identity = { resolve: jest.fn() } as unknown as IdentityResolver;
  const guard = new AuthGuard(reflector, identity);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(reflector.getAllAndOverride).mockReturnValue(false);
  });

  it('bypasses identity resolution only for explicitly public handlers', async () => {
    jest.mocked(reflector.getAllAndOverride).mockReturnValue(true);

    await expect(guard.canActivate(createContext().executionContext)).resolves.toBe(true);
    expect(identity.resolve).not.toHaveBeenCalled();
  });

  it('stores the resolved actor on the request', async () => {
    const actor = {
      id: 'user-1',
      username: 'Alice',
      roles: [],
      actorType: 'user' as const,
      source: 'gateway' as const,
    };
    jest.mocked(identity.resolve).mockResolvedValue(actor);
    const requestContext = createContext({ 'x-user-id': 'user-1' });

    await expect(guard.canActivate(requestContext.executionContext)).resolves.toBe(true);
    expect(identity.resolve).toHaveBeenCalledWith(
      requestContext.request.headers,
      'request-1',
      requestContext.request.rawHeaders,
    );
    expect(requestContext.request).toMatchObject({ user: actor });
  });

  it.each([
    ['missing-identity', 'Missing identity'],
    ['invalid-gateway-identity', 'Invalid gateway identity'],
    ['invalid-token', 'Invalid bearer token'],
  ] as const)('maps %s to a safe unauthorized response', async (reason, message) => {
    jest.mocked(identity.resolve).mockRejectedValue(new IdentityResolutionError(reason));

    await expect(guard.canActivate(createContext().executionContext)).rejects.toMatchObject({
      constructor: UnauthorizedException,
      message,
    });
  });

  it('maps Sirius infrastructure failures to service unavailable', async () => {
    jest
      .mocked(identity.resolve)
      .mockRejectedValue(new IdentityResolutionError('identity-provider-unavailable'));

    await expect(guard.canActivate(createContext().executionContext)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('fails closed when an unexpected resolver error escapes', async () => {
    jest.mocked(identity.resolve).mockRejectedValue(new Error('unexpected'));

    await expect(guard.canActivate(createContext().executionContext)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
