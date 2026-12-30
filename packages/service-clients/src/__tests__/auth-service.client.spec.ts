import { AppConfigService, parseApplicationConfig } from '@nova-cbb/config';
import { AuthServiceClient } from '../auth-service.client';
import type { ServiceHttpClient } from '../service-http.client';

describe('AuthServiceClient', () => {
  const config = {
    current: parseApplicationConfig({
      auth: { baseUrl: 'http://auth.local', verifyPath: '/verify' },
    }),
  } as AppConfigService;

  it('returns the principal verified by the auth microservice', async () => {
    const http = {
      request: jest.fn().mockResolvedValue({ id: 'user-1', username: 'Alice', roles: ['admin'] }),
    } as unknown as ServiceHttpClient;

    await expect(
      new AuthServiceClient(config, http).verify('Bearer token', 'req-1'),
    ).resolves.toEqual({ id: 'user-1', username: 'Alice', roles: ['admin'] });
    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({ service: 'auth-service', path: '/verify', method: 'POST' }),
    );
    const request = jest.mocked(http.request).mock.calls[0]?.[0];
    expect(request?.validateResponse?.({ id: 'user-1', roles: [] })).toBe(true);
    expect(request?.validateResponse?.({ id: 'user-1' })).toBe(true);
    expect(request?.validateResponse?.({ id: 1, roles: [] })).toBe(false);
    expect(request?.validateResponse?.({ id: ' ', roles: [] })).toBe(false);
    expect(request?.validateResponse?.({ id: 'user-1', roles: 'admin' })).toBe(false);
    expect(request?.validateResponse?.({ id: 'user-1', actorType: 'administrator' })).toBe(false);
    expect(request?.validateResponse?.({ id: 'user-1', tenantId: 7 })).toBe(false);
    expect(request?.validateResponse?.({ id: 'user-1', roles: [' '] })).toBe(false);
    expect(request?.validateResponse?.({ id: 'user-1', roles: [Number.NaN] })).toBe(false);
  });

  it('normalizes every remote role to a string', async () => {
    const http = {
      request: jest.fn().mockResolvedValue({ id: 'user-1', roles: ['reader', 7] }),
    } as unknown as ServiceHttpClient;

    await expect(new AuthServiceClient(config, http).verify('Bearer token')).resolves.toEqual({
      id: 'user-1',
      roles: ['reader', '7'],
    });
  });

  it('defaults omitted roles because this service does not enforce permissions', async () => {
    const http = {
      request: jest.fn().mockResolvedValue({ id: 'user-1', username: 'Alice' }),
    } as unknown as ServiceHttpClient;

    await expect(new AuthServiceClient(config, http).verify('Bearer token')).resolves.toEqual({
      id: 'user-1',
      username: 'Alice',
      roles: [],
    });
  });

  it('normalizes identity text returned by Sirius', async () => {
    const http = {
      request: jest.fn().mockResolvedValue({
        id: ' user-1 ',
        username: ' Alice ',
        tenantId: ' tenant-1 ',
        organizationId: ' org-1 ',
        roles: [' reader '],
        unexpectedClaim: 'must-not-escape-the-client-boundary',
      }),
    } as unknown as ServiceHttpClient;

    await expect(new AuthServiceClient(config, http).verify('Bearer token')).resolves.toEqual({
      id: 'user-1',
      username: 'Alice',
      tenantId: 'tenant-1',
      organizationId: 'org-1',
      roles: ['reader'],
      actorType: undefined,
    });
  });
});
