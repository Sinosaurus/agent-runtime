import {
  Inject,
  Injectable,
  Module,
  OnApplicationShutdown,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Cluster, Redis } from 'ioredis';
import { AppConfigService, type ApplicationConfig } from '@nova-cbb/config';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import {
  HealthModule,
  ReadinessRegistry,
  type ReadinessCheckResult,
} from '@nova-cbb/platform-http';
import { REDIS, type RedisClient } from './redis.constants';
import { RedisCacheService } from './redis-cache.service';

export { REDIS, type RedisClient };

export function createRedisClient(redisConfig: ApplicationConfig['redis']): RedisClient | null {
  if (!redisConfig.enabled) return null;

  const commonOptions = {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    ...(redisConfig.username ? { username: redisConfig.username } : {}),
    ...(redisConfig.password ? { password: redisConfig.password } : {}),
    ...(redisConfig.tls ? { tls: {} } : {}),
  };

  if (redisConfig.mode === 'cluster') {
    // nodes 使用 Apollo YAML 原生数组；ioredis 会负责 slot 发现和节点拓扑刷新。
    return new Cluster(redisConfig.nodes, {
      enableReadyCheck: true,
      redisOptions: commonOptions,
    });
  }

  return new Redis(redisConfig.url, commonOptions);
}

@Injectable()
export class RedisLifecycle implements OnApplicationShutdown, OnModuleInit, OnModuleDestroy {
  private readonly logger?: LoggerApi;
  private unregister?: () => void;
  readonly name = 'redis';

  constructor(
    @Inject(REDIS) private readonly redis: RedisClient | null,
    private readonly readiness: ReadinessRegistry,
    @Optional() appLogger?: AppLogger,
  ) {
    this.logger = appLogger?.forContext(RedisLifecycle.name);
    if (redis) {
      redis.on('error', (error: Error) => {
        this.logger?.error(error, 'Redis connection error');
      });
    }
  }

  onModuleInit(): void {
    if (this.redis) this.unregister = this.readiness.register(this);
  }

  async check(): Promise<ReadinessCheckResult> {
    if (!this.redis) return { status: 'up', details: { enabled: false } };
    const response = await this.redis.ping();
    return { status: response === 'PONG' ? 'up' : 'down' };
  }

  onModuleDestroy(): void {
    this.unregister?.();
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.redis) return;
    try {
      // quit 会等待已排队命令完成，配合 Nest shutdown hooks 实现有序下线。
      await this.redis.quit();
    } catch (error) {
      this.logger?.warn('Redis quit failed during shutdown; forcing disconnect', {
        error: error instanceof Error ? error.message : String(error),
      });
      this.redis.disconnect();
    }
  }
}

@Module({
  imports: [HealthModule],
  providers: [
    {
      provide: REDIS,
      inject: [AppConfigService],
      useFactory: (appConfig: AppConfigService): RedisClient | null =>
        createRedisClient(appConfig.current.redis),
    },
    RedisLifecycle,
    RedisCacheService,
  ],
  exports: [REDIS, RedisCacheService],
})
export class RedisModule {}
