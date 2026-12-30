import { AppConfigService, parseApplicationConfig } from '@nova-cbb/config';
import { GatewayIdentityResolver } from '../common/auth/gateway-identity.resolver';

function createResolver(
  headerOverrides: Partial<
    ReturnType<typeof parseApplicationConfig>['auth']['gatewayHeaders']
  > = {},
) {
  const config = {
    current: parseApplicationConfig({
      auth: { gatewayHeaders: headerOverrides },
    }),
  } as AppConfigService;
  return new GatewayIdentityResolver(config);
}

describe('GatewayIdentityResolver', () => {
  it('reports absence only when every configured identity header is missing', () => {
    expect(createResolver().resolve({ authorization: 'Bearer token' })).toEqual({
      status: 'absent',
    });
  });

  it('resolves and normalizes a complete gateway identity without calling Sirius', () => {
    expect(
      createResolver().resolve({
        'x-user-id': ' user-1 ',
        'x-user-name': ' Alice ',
        'x-user-roles': 'reader, operator,',
        'x-tenant-id': 'tenant-1',
        'x-organization-id': 'org-1',
        'x-actor-type': 'user',
      }),
    ).toEqual({
      status: 'resolved',
      user: {
        id: 'user-1',
        username: 'Alice',
        roles: ['reader', 'operator'],
        tenantId: 'tenant-1',
        organizationId: 'org-1',
        actorType: 'user',
        source: 'gateway',
      },
    });
  });

  it('supports configurable gateway header names', () => {
    const resolver = createResolver({
      userId: 'x-sirius-subject',
      username: 'x-sirius-name',
    });

    expect(
      resolver.resolve({ 'x-sirius-subject': 'user-2', 'x-sirius-name': 'Bob' }),
    ).toMatchObject({
      status: 'resolved',
      user: { id: 'user-2', username: 'Bob', roles: [] },
    });
  });

  it('rejects duplicate identity headers using the raw HTTP header list', () => {
    expect(
      createResolver().resolve({ 'x-user-id': 'user-1, user-2' }, [
        'x-user-id',
        'user-1',
        'X-User-Id',
        'user-2',
      ]),
    ).toEqual({ status: 'invalid', reason: 'Duplicate x-user-id' });
  });

  it.each([
    [{ 'x-user-name': 'Alice' }, 'Missing x-user-id'],
    [{ 'x-user-id': ['user-1', 'user-2'] }, 'Duplicate x-user-id'],
    [{ 'x-user-id': 'user-1, user-2' }, 'Invalid x-user-id'],
    [{ 'x-user-id': 'user-1', 'x-actor-type': 'administrator' }, 'Invalid x-actor-type'],
    [{ 'x-user-id': ' '.repeat(2) }, 'Invalid x-user-id'],
    [{ 'x-user-id': `user-${'x'.repeat(512)}` }, 'Invalid x-user-id'],
    [{ 'x-user-id': 'user-1', 'x-user-name': 'Alice\u0000Admin' }, 'Invalid x-user-name'],
  ])('rejects partial, duplicate or malformed gateway identity: %p', (headers, reason) => {
    expect(createResolver().resolve(headers)).toEqual({ status: 'invalid', reason });
  });
});
