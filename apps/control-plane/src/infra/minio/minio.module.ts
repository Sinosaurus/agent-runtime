import {
  Inject,
  Injectable,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Client } from 'minio';
import { AppConfigService } from '@nova-cbb/config';
import {
  HealthModule,
  ReadinessRegistry,
  type ReadinessCheckResult,
} from '@nova-cbb/platform-http';

export const MINIO = Symbol('MINIO');

@Injectable()
export class MinioReadinessContributor implements OnModuleInit, OnModuleDestroy {
  private unregister?: () => void;
  private readonly bucket: string;
  readonly name = 'minio';

  constructor(
    @Inject(MINIO) private readonly minio: Client | null,
    appConfig: AppConfigService,
    private readonly readiness: ReadinessRegistry,
  ) {
    this.bucket = appConfig.current.minio.bucket;
  }

  onModuleInit(): void {
    if (this.minio) this.unregister = this.readiness.register(this);
  }

  async check(): Promise<ReadinessCheckResult> {
    if (!this.minio) return { status: 'up', details: { enabled: false } };
    try {
      // readiness 只验证依赖可用且目标 bucket 已预创建，不在启动阶段隐式创建生产资源。
      const bucketPresent = await this.minio.bucketExists(this.bucket);
      return bucketPresent
        ? { status: 'up' }
        : { status: 'down', details: { bucketPresent: false } };
    } catch {
      return { status: 'down' };
    }
  }

  onModuleDestroy(): void {
    this.unregister?.();
  }
}

@Module({
  imports: [HealthModule],
  providers: [
    {
      provide: MINIO,
      inject: [AppConfigService],
      useFactory: (appConfig: AppConfigService): Client | null =>
        appConfig.current.minio.enabled
          ? new Client({
              endPoint: appConfig.current.minio.endpoint,
              port: appConfig.current.minio.port,
              useSSL: appConfig.current.minio.useSsl,
              accessKey: appConfig.current.minio.accessKey,
              secretKey: appConfig.current.minio.secretKey,
            })
          : null,
    },
    MinioReadinessContributor,
  ],
  exports: [MINIO],
})
export class MinioModule {}
