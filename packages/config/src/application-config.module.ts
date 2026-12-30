import { Global, Logger, Module, type Provider } from '@nestjs/common';
import { ApolloClient } from './apollo-client';
import { AppConfigService } from './app-config.service';
import {
  APPLICATION_CONFIG_SCHEMA_VERSION,
  normalizeApplicationConfigInput,
  parseApplicationConfig,
  validateApplicationConfigForEnvironment,
} from './application-config';
import { loadBootstrapConfig, type BootstrapConfig } from './bootstrap-config';

export const BOOTSTRAP_CONFIG = Symbol('BOOTSTRAP_CONFIG');

const bootstrapProvider: Provider = {
  provide: BOOTSTRAP_CONFIG,
  useFactory: (): BootstrapConfig => loadBootstrapConfig(process.env),
};

const appConfigProvider: Provider = {
  provide: AppConfigService,
  inject: [BOOTSTRAP_CONFIG],
  useFactory: async (bootstrap: BootstrapConfig): Promise<AppConfigService> => {
    const apollo = new ApolloClient(bootstrap, {
      normalizeDocument: normalizeApplicationConfigInput,
      schemaVersion: APPLICATION_CONFIG_SCHEMA_VERSION,
    });
    const logger = new Logger('ApplicationConfigBootstrap');
    const localOverrides: Record<string, unknown> = {
      app: { name: bootstrap.APOLLO_APP_ID },
    };
    if (!bootstrap.APOLLO_ENABLED && bootstrap.NODE_ENV !== 'production') {
      const llmOverrides: Record<string, unknown> = {};
      if (process.env.LLM_DEFAULT_PROVIDER) {
        llmOverrides.defaultProvider = process.env.LLM_DEFAULT_PROVIDER;
      }
      if (process.env.GEMINI_API_KEY) {
        llmOverrides.gemini = {
          apiKey: process.env.GEMINI_API_KEY,
          ...(process.env.GEMINI_BASE_URL ? { baseUrl: process.env.GEMINI_BASE_URL } : {}),
          ...(process.env.GEMINI_MODEL
            ? { chatModel: process.env.GEMINI_MODEL, visionModel: process.env.GEMINI_MODEL }
            : {}),
        };
      }
      if (process.env.DEEPSEEK_API_KEY) {
        llmOverrides.deepseek = { apiKey: process.env.DEEPSEEK_API_KEY };
      }
      if (process.env.GLM_API_KEY) {
        llmOverrides.glm = { apiKey: process.env.GLM_API_KEY };
      }
      if (process.env.VLLM_BASE_URL || process.env.VLLM_MODEL) {
        llmOverrides.vllm = {
          ...(process.env.VLLM_API_KEY ? { apiKey: process.env.VLLM_API_KEY } : {}),
          ...(process.env.VLLM_BASE_URL ? { baseUrl: process.env.VLLM_BASE_URL } : {}),
          ...(process.env.VLLM_MODEL
            ? { chatModel: process.env.VLLM_MODEL, visionModel: process.env.VLLM_MODEL }
            : {}),
        };
      }
      if (Object.keys(llmOverrides).length > 0) {
        localOverrides.llm = llmOverrides;
      }
    }
    let config = parseApplicationConfig(localOverrides);
    let source: 'apollo' | 'cache' | 'local' = 'local';

    if (bootstrap.APOLLO_ENABLED) {
      try {
        // 先校验候选快照，再 commit；消费者永远不会看到半更新或非法配置。
        const candidate = await apollo.prepare();
        config = parseApplicationConfig(candidate, { environment: bootstrap.NODE_ENV });
        apollo.commitPrepared(config);
        source = 'apollo';
        await apollo.saveCache().catch((error: unknown) => {
          logger.warn('Started with Apollo configuration, but could not persist the local cache');
          logger.debug(error);
        });
      } catch (remoteError) {
        apollo.discardPrepared();
        if (bootstrap.APOLLO_STARTUP_STRATEGY === 'fail-fast') throw remoteError;

        // 远端不可用时只接受身份、schema 版本、有效期和 checksum 均匹配的缓存。
        const cached = await apollo.loadCache();
        if (cached) {
          try {
            config = parseApplicationConfig(cached, { environment: bootstrap.NODE_ENV });
            source = 'cache';
            logger.warn('Apollo is unavailable; started with the last valid cached snapshot');
          } catch (cacheError) {
            if (bootstrap.APOLLO_STARTUP_STRATEGY === 'cache-fallback') throw cacheError;
          }
        } else if (bootstrap.APOLLO_STARTUP_STRATEGY === 'cache-fallback') {
          throw new Error('Apollo is unavailable and no valid local cache exists', {
            cause: remoteError,
          });
        }
      }
    }

    config = validateApplicationConfigForEnvironment(config, bootstrap.NODE_ENV);
    const service = new AppConfigService(bootstrap, apollo, config, source);
    service.startRefresh();
    return service;
  },
};

@Global()
@Module({
  providers: [bootstrapProvider, appConfigProvider],
  exports: [AppConfigService, BOOTSTRAP_CONFIG],
})
/**
 * 全局应用配置模块。
 *
 * 业务模块只注入 AppConfigService，不应直接创建 ApolloClient 或读取应用级环境变量。
 */
export class ApplicationConfigModule {}
