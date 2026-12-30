import { Injectable } from '@nestjs/common';
import { ChatOpenAI } from '@langchain/openai';
import { AppConfigService } from '@nova-cbb/config';
import type { LlmProviderName } from '../types/document-grounding.types';

export type LlmTaskRole = 'extraction' | 'reasoning' | 'vision';

export interface ResolvedModelConfig {
  provider: LlmProviderName;
  modelName: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
}

/**
 * 统一管理 DeepSeek、GLM（智谱）与 Gemini 模型路由。
 * 三者均支持 OpenAI 兼容接口，统一通过 @langchain/openai 的 ChatOpenAI 接入。
 */
@Injectable()
export class LlmRouterService {
  constructor(private readonly appConfig: AppConfigService) {}

  resolveConfig(role: LlmTaskRole, preferredProvider?: LlmProviderName): ResolvedModelConfig {
    const llm = this.appConfig.current.llm;
    const provider = preferredProvider ?? llm.defaultProvider;

    if (role === 'vision') {
      if (provider === 'vllm') {
        return {
          provider: 'vllm',
          modelName: llm.vllm.visionModel,
          baseUrl: llm.vllm.baseUrl,
          apiKey: llm.vllm.apiKey,
          timeoutMs: llm.vllm.timeoutMs,
        };
      }
      if (provider === 'gemini' || (!llm.glm.apiKey.trim() && llm.gemini.apiKey.trim())) {
        return {
          provider: 'gemini',
          modelName: llm.gemini.visionModel,
          baseUrl: llm.gemini.baseUrl,
          apiKey: llm.gemini.apiKey,
          timeoutMs: llm.gemini.timeoutMs,
        };
      }
      return {
        provider: 'glm',
        modelName: llm.glm.visionModel,
        baseUrl: llm.glm.baseUrl,
        apiKey: llm.glm.apiKey,
        timeoutMs: llm.glm.timeoutMs,
      };
    }

    if (provider === 'vllm') {
      return {
        provider: 'vllm',
        modelName: llm.vllm.chatModel,
        baseUrl: llm.vllm.baseUrl,
        apiKey: llm.vllm.apiKey,
        timeoutMs: llm.vllm.timeoutMs,
      };
    }

    if (provider === 'gemini') {
      return {
        provider: 'gemini',
        modelName: llm.gemini.chatModel,
        baseUrl: llm.gemini.baseUrl,
        apiKey: llm.gemini.apiKey,
        timeoutMs: llm.gemini.timeoutMs,
      };
    }

    if (provider === 'glm') {
      return {
        provider: 'glm',
        modelName: llm.glm.chatModel,
        baseUrl: llm.glm.baseUrl,
        apiKey: llm.glm.apiKey,
        timeoutMs: llm.glm.timeoutMs,
      };
    }

    return {
      provider: 'deepseek',
      modelName: role === 'reasoning' ? llm.deepseek.reasoningModel : llm.deepseek.chatModel,
      baseUrl: llm.deepseek.baseUrl,
      apiKey: llm.deepseek.apiKey,
      timeoutMs: llm.deepseek.timeoutMs,
    };
  }

  isConfigured(role: LlmTaskRole, preferredProvider?: LlmProviderName): boolean {
    const cfg = this.resolveConfig(role, preferredProvider);
    // 私有部署 vLLM 不强制要求真实 API Key，只要配置了 baseUrl 即可访问
    if (cfg.provider === 'vllm') {
      return cfg.baseUrl.trim().length > 0;
    }
    return cfg.apiKey.trim().length > 0;
  }

  getChatModel(
    role: LlmTaskRole,
    options: { provider?: LlmProviderName; temperature?: number } = {},
  ): ChatOpenAI {
    const cfg = this.resolveConfig(role, options.provider);
    const effectiveApiKey =
      cfg.provider === 'vllm' ? cfg.apiKey.trim() || 'EMPTY' : cfg.apiKey.trim();
    if (!effectiveApiKey) {
      throw new Error(
        `LLM provider "${cfg.provider}" API key is not configured for role "${role}". ` +
          `Configure llm.${cfg.provider}.apiKey in Apollo configuration (or GEMINI_API_KEY in local dev).`,
      );
    }

    return new ChatOpenAI({
      model: cfg.modelName,
      apiKey: effectiveApiKey,
      temperature: options.temperature ?? 0,
      timeout: cfg.timeoutMs,
      configuration: {
        baseURL: cfg.baseUrl,
      },
    });
  }
}
