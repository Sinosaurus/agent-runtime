import { AuthServiceClient, ServiceClientError } from '@nova-cbb/service-clients';
import type { GatewayIdentityResolver } from '../common/auth/gateway-identity.resolver';
import { IdentityResolutionError, IdentityResolver } from '../common/auth/identity.resolver';

describe('IdentityResolver', () => {
  const gateway = { resolve: jest.fn() } as unknown as GatewayIdentityResolver;
  const authClient = { verify: jest.fn() } as unknown as AuthServiceClient;
  const resolver = new IdentityResolver(gateway, authClient);
  const invalidAuthorizationCases: Array<
    [string | string[] | undefined, 'missing-identity' | 'invalid-token']
  > = [
    [undefined, 'missing-identity'],
    ['Basic token', 'invalid-token'],
    ['Bearer ', 'invalid-token'],
    [['Bearer one', 'Bearer two'], 'invalid-token'],
  ];

  beforeEach(() => jest.clearAllMocks());

  it('uses a complete gateway identity first and never calls Sirius', async () => {
    const user = {
      id: 'user-1',
      roles: [],
      actorType: 'user' as const,
      source: 'gateway' as const,
    };
    jest.mocked(gateway.resolve).mockReturnValue({ status: 'resolved', user });

    await expect(
      resolver.resolve({ 'x-user-id': 'user-1', authorization: 'Bearer token' }, 'request-1'),
    ).resolves.toBe(user);
    expect(authClient.verify).not.toHaveBeenCalled();
  });

  it('falls back to Sirius only when every gateway identity header is absent', async () => {
    jest.mocked(gateway.resolve).mockReturnValue({ status: 'absent' });
    jest.mocked(authClient.verify).mockResolvedValue({
      id: 'user-2',
      username: 'Bob',
      roles: ['reader'],
      tenantId: 'tenant-1',
    });

    await expect(resolver.resolve({ authorization: 'Bearer token' }, 'request-2')).resolves.toEqual(
      {
        id: 'user-2',
        username: 'Bob',
        roles: ['reader'],
        tenantId: 'tenant-1',
        actorType: 'user',
        source: 'sirius-token',
      },
    );
    expect(authClient.verify).toHaveBeenCalledWith('Bearer token', 'request-2');
  });

  it('does not downgrade malformed or partial gateway identity to token verification', async () => {
    jest
      .mocked(gateway.resolve)
      .mockReturnValue({ status: 'invalid', reason: 'Missing x-user-id' });

    await expect(
      resolver.resolve({ 'x-user-name': 'Alice', authorization: 'Bearer token' }),
    ).rejects.toMatchObject({ reason: 'invalid-gateway-identity' });
    expect(authClient.verify).not.toHaveBeenCalled();
  });

  it.each(invalidAuthorizationCases)(
    'rejects a missing, malformed or duplicate bearer value: %p',
    async (authorization, reason) => {
      jest.mocked(gateway.resolve).mockReturnValue({ status: 'absent' });

      await expect(resolver.resolve({ authorization })).rejects.toMatchObject({
        reason,
      });
      expect(authClient.verify).not.toHaveBeenCalled();
    },
  );

  it('rejects duplicate authorization headers before calling Sirius', async () => {
    jest.mocked(gateway.resolve).mockReturnValue({ status: 'absent' });

    await expect(
      resolver.resolve({ authorization: 'Bearer one' }, 'request-1', [
        'authorization',
        'Bearer one',
        'Authorization',
        'Bearer two',
      ]),
    ).rejects.toMatchObject({ reason: 'invalid-token' });
    expect(authClient.verify).not.toHaveBeenCalled();
  });

  it('allows asynchronous workers to resolve an explicit token without HTTP gateway headers', async () => {
    jest.mocked(authClient.verify).mockResolvedValue({ id: 'user-3' });

    await expect(resolver.resolveFromToken('  Bearer worker-token  ', 'job-1')).resolves.toEqual({
      id: 'user-3',
      roles: [],
      actorType: 'user',
      source: 'sirius-token',
    });
    expect(authClient.verify).toHaveBeenCalledWith('Bearer worker-token', 'job-1');
  });

  it.each([
    [new ServiceClientError('auth-service', 'rejected', 401), 'invalid-token'],
    [new ServiceClientError('auth-service', 'forbidden', 403), 'invalid-token'],
    [new ServiceClientError('auth-service', 'unavailable', 503), 'identity-provider-unavailable'],
    [new Error('network'), 'identity-provider-unavailable'],
  ] as const)('classifies Sirius failures without leaking details', async (failure, reason) => {
    jest.mocked(authClient.verify).mockRejectedValue(failure);

    await expect(resolver.resolveFromToken('Bearer token')).rejects.toEqual(
      expect.objectContaining<Partial<IdentityResolutionError>>({ reason }),
    );
  });

  it('rejects malformed explicit async tokens before calling Sirius', async () => {
    await expect(resolver.resolveFromToken('token')).rejects.toMatchObject({
      reason: 'invalid-token',
    });
    expect(authClient.verify).not.toHaveBeenCalled();
  });

  it('creates an explicit system actor for scheduled work', () => {
    expect(resolver.system(' order-timeout-job ', ' Order timeout worker ')).toEqual({
      id: 'order-timeout-job',
      username: 'Order timeout worker',
      roles: [],
      actorType: 'system',
      source: 'system',
    });
    expect(() => resolver.system(' ')).toThrow('Invalid system actor id');
  });
});
