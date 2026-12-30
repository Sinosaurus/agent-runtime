import type { AppConfigService } from '@nova-cbb/config';
import type { ReadinessRegistry } from '@nova-cbb/platform-http';
import type { Client } from 'minio';
import { MinioReadinessContributor } from '../minio.module';

function config(bucket = 'attachments'): AppConfigService {
  return { current: { minio: { bucket } } } as unknown as AppConfigService;
}

describe('MinioReadinessContributor', () => {
  it('registers, verifies the configured bucket and unregisters on shutdown', async () => {
    const unregister = jest.fn();
    const readiness = { register: jest.fn(() => unregister) } as unknown as ReadinessRegistry;
    const minio = { bucketExists: jest.fn().mockResolvedValue(true) } as unknown as Client;
    const contributor = new MinioReadinessContributor(minio, config(), readiness);

    contributor.onModuleInit();
    expect(readiness.register).toHaveBeenCalledWith(contributor);
    await expect(contributor.check()).resolves.toEqual({ status: 'up' });
    expect(minio.bucketExists).toHaveBeenCalledWith('attachments');

    contributor.onModuleDestroy();
    expect(unregister).toHaveBeenCalledTimes(1);
  });

  it('reports a missing bucket or transport failure as down without leaking details', async () => {
    const readiness = { register: jest.fn() } as unknown as ReadinessRegistry;
    const missing = new MinioReadinessContributor(
      { bucketExists: jest.fn().mockResolvedValue(false) } as unknown as Client,
      config('documents'),
      readiness,
    );
    const failed = new MinioReadinessContributor(
      {
        bucketExists: jest.fn().mockRejectedValue(new Error('secret endpoint failed')),
      } as unknown as Client,
      config(),
      readiness,
    );

    await expect(missing.check()).resolves.toEqual({
      status: 'down',
      details: { bucketPresent: false },
    });
    await expect(failed.check()).resolves.toEqual({ status: 'down' });
  });

  it('treats intentionally disabled MinIO as ready and does not register it', async () => {
    const readiness = { register: jest.fn() } as unknown as ReadinessRegistry;
    const contributor = new MinioReadinessContributor(null, config(), readiness);

    contributor.onModuleInit();
    await expect(contributor.check()).resolves.toEqual({
      status: 'up',
      details: { enabled: false },
    });
    expect(readiness.register).not.toHaveBeenCalled();
    expect(() => contributor.onModuleDestroy()).not.toThrow();
  });
});
