import { AppConfigService, parseApplicationConfig } from '@nova-cbb/config';
import { AppLogger } from '@nova-cbb/logger';
import { AuditServiceClient } from '../audit-service.client';
import type { ServiceHttpClient } from '../service-http.client';

describe('AuditServiceClient', () => {
  const config = {
    current: parseApplicationConfig({
      audit: { enabled: true, baseUrl: 'http://audit.local', eventsPath: '/events' },
    }),
  } as AppConfigService;
  const log = { error: jest.fn() };
  const logger = { forContext: jest.fn(() => log) } as unknown as AppLogger;

  afterEach(() => jest.clearAllMocks());

  it('does not call the audit transport when auditing is disabled', async () => {
    const http = { request: jest.fn() } as unknown as ServiceHttpClient;
    const disabledConfig = {
      current: parseApplicationConfig({ audit: { enabled: false } }),
    } as AppConfigService;

    await expect(
      new AuditServiceClient(disabledConfig, http, logger).record({
        actorId: 'user-1',
        action: 'GET',
        resource: '/todos',
        result: 'success',
        durationMs: 4,
      }),
    ).resolves.toBeUndefined();
    expect(http.request).not.toHaveBeenCalled();
  });

  it('propagates request and trace context without delegating the user bearer token', async () => {
    const http = {
      request: jest.fn().mockResolvedValue(undefined),
    } as unknown as ServiceHttpClient;
    const client = new AuditServiceClient(config, http, logger);

    await client.record(
      {
        actorId: 'user-1',
        action: 'POST',
        resource: '/todos',
        result: 'success',
        durationMs: 12,
        requestId: 'request-1',
      },
      {
        authorization: 'Bearer must-not-propagate',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
        tracestate: 'vendor=value',
      },
    );

    expect(http.request).toHaveBeenCalledWith(
      expect.objectContaining({
        context: {
          actorId: 'user-1',
          requestId: 'request-1',
          traceparent: expect.stringContaining('4bf92f3577b34da6a3ce929d0e0e4736'),
          tracestate: 'vendor=value',
        },
      }),
    );
    expect(JSON.stringify((http.request as jest.Mock).mock.calls)).not.toContain(
      'must-not-propagate',
    );
  });

  it('logs delivery failure without rejecting the business operation', async () => {
    const transportError = new Error('audit unavailable');
    const http = {
      request: jest.fn().mockRejectedValue(transportError),
    } as unknown as ServiceHttpClient;
    const client = new AuditServiceClient(config, http, logger);

    await expect(
      client.record({
        actorId: 'user-1',
        action: 'DELETE',
        resource: '/todos/:id',
        result: 'failure',
        durationMs: 18,
        requestId: 'request-2',
      }),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith(
      transportError,
      'audit event delivery failed',
      expect.objectContaining({ action: 'DELETE', requestId: 'request-2' }),
    );
  });
});
