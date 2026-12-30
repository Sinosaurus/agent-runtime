import { AppLogger } from '@nova-cbb/logger';
import { ServiceClientError } from '../service-client.error';
import { ServiceHttpClient } from '../service-http.client';

describe('ServiceHttpClient', () => {
  const log = { error: jest.fn(), warn: jest.fn() };
  const logger = { forContext: jest.fn(() => log) } as unknown as AppLogger;
  const client = new ServiceHttpClient(logger);

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('forwards service identity context and unwraps API envelopes', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'user-1', roles: ['reader'] } }), {
        status: 200,
      }),
    );

    const result = await client.request<{ id: string }>({
      service: 'auth-service',
      baseUrl: 'http://auth.local',
      path: '/verify',
      timeoutMs: 500,
      method: 'POST',
      context: {
        authorization: 'Bearer token',
        requestId: 'request-1',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        tracestate: 'vendor=value',
      },
    });

    expect(result.id).toBe('user-1');
    const [, init] = fetchSpy.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
    expect(new Headers(init?.headers).get('x-request-id')).toBe('request-1');
    expect(new Headers(init?.headers).get('traceparent')).toContain(
      '4bf92f3577b34da6a3ce929d0e0e4736',
    );
    expect(new Headers(init?.headers).get('tracestate')).toBe('vendor=value');
  });

  it('maps network errors to retryable service errors', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('connect refused'));

    await expect(
      client.request({
        service: 'audit-service',
        baseUrl: 'http://audit.local',
        path: '/events',
        timeoutMs: 500,
      }),
    ).rejects.toMatchObject({
      name: 'ServiceClientError',
      service: 'audit-service',
      retryable: true,
      reason: 'network',
    } satisfies Partial<ServiceClientError>);
    expect(log.error).toHaveBeenCalledWith(
      expect.any(ServiceClientError),
      'downstream request failed',
      expect.objectContaining({ service: 'audit-service', reason: 'network', retryable: true }),
    );
  });

  it('classifies timeouts separately from other transport failures', async () => {
    const timeout = Object.assign(new Error('request timed out'), { name: 'TimeoutError' });
    jest.spyOn(global, 'fetch').mockRejectedValue(timeout);

    await expect(
      client.request({
        service: 'auth-service',
        baseUrl: 'http://auth.local',
        path: '/verify',
        timeoutMs: 10,
      }),
    ).rejects.toMatchObject({ reason: 'timeout', retryable: true });
  });

  it.each([
    [400, false],
    [401, false],
    [429, true],
    [500, true],
    [503, true],
  ])(
    'maps downstream status %i with retryable=%s without leaking its body',
    async (status, retryable) => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify({ secret: 'must-not-be-logged' }), { status }),
        );

      await expect(
        client.request({
          service: 'message-service',
          baseUrl: 'http://message.local',
          path: '/messages',
          timeoutMs: 500,
          method: 'POST',
          body: { text: 'hello' },
        }),
      ).rejects.toMatchObject({ status, retryable, reason: 'http' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify([...log.error.mock.calls, ...log.warn.mock.calls])).not.toContain(
        'must-not-be-logged',
      );
    },
  );

  it('rejects malformed JSON and schema-invalid payloads as invalid responses', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 123 }), { status: 200 }));

    const request = {
      service: 'auth-service',
      baseUrl: 'http://auth.local',
      path: '/verify',
      timeoutMs: 500,
    } as const;
    await expect(client.request(request)).rejects.toMatchObject({ reason: 'invalid-response' });
    await expect(
      client.request({
        ...request,
        validateResponse: (payload) =>
          typeof payload === 'object' &&
          payload !== null &&
          typeof (payload as { id?: unknown }).id === 'string',
      }),
    ).rejects.toMatchObject({ reason: 'invalid-response', retryable: false });
  });

  it('supports idempotency keys but rejects protected header overrides', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }));
    await client.request({
      service: 'message-service',
      baseUrl: 'http://message.local',
      path: '/messages',
      timeoutMs: 500,
      method: 'POST',
      idempotencyKey: 'message-command-1',
    });
    const [, init] = fetchSpy.mock.calls[0] ?? [];
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('message-command-1');

    await expect(
      client.request({
        service: 'message-service',
        baseUrl: 'http://message.local',
        path: '/messages',
        timeoutMs: 500,
        headers: { authorization: 'Bearer bypass' },
      }),
    ).rejects.toMatchObject({ reason: 'invalid-request' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('allows safe custom headers and propagates the actor identity', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    await client.request({
      service: 'inventory-service',
      baseUrl: 'http://inventory.local',
      path: '/stock',
      timeoutMs: 500,
      headers: { 'x-client-version': 'v2' },
      context: { actorId: 'actor-1' },
    });

    const [, init] = fetchSpy.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(headers.get('x-client-version')).toBe('v2');
    expect(headers.get('x-actor-id')).toBe('actor-1');
    expect(init?.method).toBe('GET');
  });
});
