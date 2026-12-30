import { ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService, parseApplicationConfig } from '@nova-cbb/config';
import { MessageServiceClient } from '../message-service.client';
import type { ServiceHttpClient } from '../service-http.client';

describe('MessageServiceClient', () => {
  const http = { request: jest.fn() } as unknown as ServiceHttpClient;

  afterEach(() => jest.clearAllMocks());

  it('fails locally without issuing HTTP when messaging is disabled', () => {
    const client = new MessageServiceClient(configWith({ enabled: false }), http);

    expect(() => client.send(command)).toThrow(ServiceUnavailableException);
    expect(http.request).not.toHaveBeenCalled();
  });

  it('forwards configured endpoint, command and request context', async () => {
    const receipt = { messageId: 'message-1', acceptedAt: '2026-08-25T00:00:00.000Z' };
    jest.mocked(http.request).mockResolvedValue(receipt);
    const client = new MessageServiceClient(
      configWith({
        enabled: true,
        baseUrl: 'http://message.internal',
        sendPath: '/v1/messages',
        timeoutMs: 2300,
      }),
      http,
    );
    const context = { requestId: 'request-1', actorId: 'actor-1' };

    await expect(client.send(command, context)).resolves.toEqual(receipt);
    expect(http.request).toHaveBeenCalledWith({
      service: 'message-service',
      baseUrl: 'http://message.internal',
      path: '/v1/messages',
      timeoutMs: 2300,
      method: 'POST',
      body: command,
      context,
      validateResponse: expect.any(Function),
    });
  });

  it.each([
    [{ messageId: 'message-1', acceptedAt: '2026-08-25T00:00:00.000Z' }, true],
    [{ messageId: 'message-1' }, false],
    [{ messageId: 1, acceptedAt: '2026-08-25T00:00:00.000Z' }, false],
    [null, false],
  ])('validates the runtime receipt contract for %p', async (payload, expected) => {
    jest.mocked(http.request).mockResolvedValue(payload as never);
    const client = new MessageServiceClient(configWith({ enabled: true }), http);

    await client.send(command);
    const request = jest.mocked(http.request).mock.calls[0]?.[0];
    expect(request?.validateResponse?.(payload)).toBe(expected);
  });
});

const command = {
  recipientId: 'user-1',
  templateCode: 'ORDER_CONFIRMED',
  variables: { orderId: 'order-1' },
};

function configWith(message: Record<string, unknown>): AppConfigService {
  return {
    current: parseApplicationConfig({ message }),
  } as AppConfigService;
}
