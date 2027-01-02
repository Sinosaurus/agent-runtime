import { signSsoSessionToken, verifySsoSessionToken } from '../common/auth/sso-session';

describe('sso-session', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.SSO_SESSION_SECRET;
    delete process.env.JWT_SECRET;
    process.env.NODE_ENV = 'test';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('signs and verifies a valid session token in non-production', () => {
    const token = signSsoSessionToken(
      {
        sub: 'u-1',
        username: 'alice',
        roles: ['admin'],
        tenantId: 't-1',
      },
      600,
    );

    expect(token.startsWith('sso.')).toBe(true);
    const verified = verifySsoSessionToken(token);
    expect(verified).toMatchObject({
      sub: 'u-1',
      username: 'alice',
      roles: ['admin'],
      tenantId: 't-1',
    });
  });

  it('rejects tampered tokens', () => {
    const token = signSsoSessionToken({ sub: 'u-1', roles: ['user'] }, 600);
    const [prefix, payload, sig] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: 'u-1', roles: ['admin'], exp: Math.floor(Date.now() / 1000) + 600 }),
    ).toString('base64url');
    expect(verifySsoSessionToken(`${prefix}.${forgedPayload}.${sig}`)).toBeUndefined();
    expect(verifySsoSessionToken(`${prefix}.${payload}.invalid-sig`)).toBeUndefined();
  });

  it('rejects expired tokens', () => {
    const token = signSsoSessionToken({ sub: 'u-1', roles: ['user'] }, -10);
    expect(verifySsoSessionToken(token)).toBeUndefined();
  });

  it('throws in production when secret is missing or placeholder', () => {
    process.env.NODE_ENV = 'production';
    expect(() => signSsoSessionToken({ sub: 'u-1', roles: ['admin'] }, 600)).toThrow(
      /SSO_SESSION_SECRET or JWT_SECRET/,
    );

    process.env.SSO_SESSION_SECRET = 'replace-with-32-bytes-random-secret';
    expect(() => signSsoSessionToken({ sub: 'u-1', roles: ['admin'] }, 600)).toThrow(
      /SSO_SESSION_SECRET or JWT_SECRET/,
    );

    process.env.SSO_SESSION_SECRET = 'nova-dev-sso-session-secret-change-in-production';
    expect(() => signSsoSessionToken({ sub: 'u-1', roles: ['admin'] }, 600)).toThrow(
      /SSO_SESSION_SECRET or JWT_SECRET/,
    );
  });

  it('succeeds in production when a strong non-placeholder secret is configured', () => {
    process.env.NODE_ENV = 'production';
    process.env.SSO_SESSION_SECRET = 'x'.repeat(32);

    const token = signSsoSessionToken({ sub: 'prod-u', roles: ['user'] }, 600);
    expect(verifySsoSessionToken(token)?.sub).toBe('prod-u');
  });
});
