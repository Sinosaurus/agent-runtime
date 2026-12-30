import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { ApolloClient } from './apollo-client';
import { parseApplicationConfig, type ApplicationConfig } from './application-config';
import type { BootstrapConfig } from './bootstrap-config';
import { deepFreeze } from './config-object';

export const APP_CONFIG_CHANGED = 'config.changed';

export type AppConfigSource = 'apollo' | 'cache' | 'local';

export interface AppConfigStatus {
  lastError?: string;
  lastErrorAt?: string;
  lastSuccessAt: string;
  revision: number;
  source: AppConfigSource;
  watching: boolean;
}

@Injectable()
export class AppConfigService implements OnApplicationShutdown {
  private readonly logger = new Logger(AppConfigService.name);
  private readonly events = new EventEmitter();
  private refreshTimer?: NodeJS.Timeout;
  private refreshInFlight?: Promise<boolean>;
  private value: ApplicationConfig;
  private state: Omit<AppConfigStatus, 'watching'>;

  constructor(
    private readonly bootstrap: BootstrapConfig,
    private readonly apollo: ApolloClient,
    initial: ApplicationConfig,
    source: AppConfigSource = 'local',
  ) {
    this.value = deepFreeze(initial);
    this.state = {
      lastSuccessAt: new Date().toISOString(),
      revision: 1,
      source,
    };
  }

  get current(): Readonly<ApplicationConfig> {
    return this.value;
  }

  get status(): Readonly<AppConfigStatus> {
    return { ...this.state, watching: this.apollo.watching };
  }

  onChange(listener: (config: Readonly<ApplicationConfig>) => void): () => void {
    this.events.on(APP_CONFIG_CHANGED, listener);
    return () => this.events.off(APP_CONFIG_CHANGED, listener);
  }

  startRefresh(): void {
    if (!this.bootstrap.APOLLO_ENABLED || this.refreshTimer) return;
    this.apollo.startWatching(
      async (namespaces) => {
        await this.refresh(namespaces);
      },
      (error) => this.recordError('Apollo long polling failed; retrying', error),
    );
    this.refreshTimer = setInterval(
      () => void this.refresh(),
      this.bootstrap.APOLLO_REFRESH_INTERVAL_MS,
    );
    this.refreshTimer.unref();
  }

  async refresh(namespaces?: string[]): Promise<boolean> {
    // 合并并发刷新，避免定时任务和 Apollo long poll 同时提交不同快照。
    this.refreshInFlight ??= this.performRefresh(namespaces).finally(() => {
      this.refreshInFlight = undefined;
    });
    return this.refreshInFlight;
  }

  private async performRefresh(namespaces?: string[]): Promise<boolean> {
    try {
      const candidate = await this.apollo.prepare(namespaces);
      const next = deepFreeze(
        parseApplicationConfig(candidate, { environment: this.bootstrap.NODE_ENV }),
      );
      this.apollo.commitPrepared(next);
      try {
        await this.apollo.saveCache();
      } catch (error) {
        this.logger.warn('Apollo configuration is valid but the local cache could not be updated');
        this.logger.debug(error);
      }

      const changed = !isDeepStrictEqual(this.value, next);
      this.state = {
        lastSuccessAt: new Date().toISOString(),
        revision: changed ? this.state.revision + 1 : this.state.revision,
        source: 'apollo',
      };
      if (!changed) return false;

      // 只有完整校验、commit 和状态更新都完成后，才原子替换对外可见值并通知监听者。
      this.value = next;
      this.publishChange();
      this.logger.log('Apollo configuration refreshed');
      return true;
    } catch (error) {
      this.apollo.discardPrepared();
      this.recordError('Apollo refresh rejected; keeping the last valid snapshot', error);
      return false;
    }
  }

  private recordError(message: string, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    this.state = {
      ...this.state,
      lastError: detail,
      lastErrorAt: new Date().toISOString(),
    };
    this.logger.error(message, error instanceof Error ? error.stack : detail);
  }

  private publishChange(): void {
    for (const listener of this.events.listeners(APP_CONFIG_CHANGED)) {
      try {
        (listener as (config: Readonly<ApplicationConfig>) => void)(this.current);
      } catch (error) {
        // 单个资源的热更新失败不能阻断其他监听者；失败资源应由自身 readiness 暴露状态。
        this.logger.error(
          'Application configuration listener failed',
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
  }

  onApplicationShutdown(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    this.apollo.stopWatching();
    this.events.removeAllListeners();
  }
}
