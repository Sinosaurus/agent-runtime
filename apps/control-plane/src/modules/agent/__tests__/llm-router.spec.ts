import { parseApplicationConfig, type AppConfigService } from '@nova-cbb/config';
import { LlmRouterService } from '../llm/llm-router.service';

function createConfigService(overrides: Record<string, unknown> = {}): AppConfigService {
  const current = parseApplicationConfig(overrides);
  return { current } as AppConfigService;
}

describe('LlmRouterService', () => {
  it('routes extraction/reasoning to DeepSeek by default and vision to GLM', () => {
    const router = new LlmRouterService(
      createConfigService({
        llm: {
          defaultProvider: 'deepseek',
          deepseek: { apiKey: 'ds-key' },
          glm: { apiKey: 'glm-key' },
        },
      }),
    );

    expect(router.resolveConfig('extraction')).toMatchObject({
      provider: 'deepseek',
      modelName: 'deepseek-chat',
    });
    expect(router.resolveConfig('reasoning')).toMatchObject({
      provider: 'deepseek',
      modelName: 'deepseek-reasoner',
    });
    expect(router.resolveConfig('vision')).toMatchObject({
      provider: 'glm',
      modelName: 'glm-4v-plus',
    });
  });

  it('supports overriding extraction provider to GLM', () => {
    const router = new LlmRouterService(
      createConfigService({
        llm: {
          glm: { apiKey: 'glm-key', chatModel: 'glm-4-plus' },
        },
      }),
    );

    expect(router.resolveConfig('extraction', 'glm')).toMatchObject({
      provider: 'glm',
      modelName: 'glm-4-plus',
    });
  });

  it('routes extraction and vision to Gemini when configured as default', () => {
    const router = new LlmRouterService(
      createConfigService({
        llm: {
          defaultProvider: 'gemini',
          gemini: {
            apiKey: 'gemini-key',
            chatModel: 'gemini-2.5-flash',
            visionModel: 'gemini-2.5-flash',
          },
        },
      }),
    );

    expect(router.resolveConfig('extraction')).toMatchObject({
      provider: 'gemini',
      modelName: 'gemini-2.5-flash',
    });
    expect(router.resolveConfig('vision')).toMatchObject({
      provider: 'gemini',
      modelName: 'gemini-2.5-flash',
    });
  });

  it('throws clear error when apiKey is missing and allows vllm with empty apiKey', () => {
    const router = new LlmRouterService(
      createConfigService({
        llm: { vllm: { apiKey: '' } },
      }),
    );
    expect(() => router.getChatModel('extraction')).toThrow('llm.deepseek.apiKey');
    expect(router.isConfigured('extraction', 'vllm')).toBe(true);
    expect(router.resolveConfig('extraction', 'gemini').modelName).toBe('gemini-2.5-flash');
  });
});
