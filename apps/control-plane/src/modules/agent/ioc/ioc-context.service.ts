import { Injectable } from '@nestjs/common';
import { AppLogger, type LoggerApi } from '@nova-cbb/logger';
import { z } from 'zod';
import { LlmRouterService } from '../llm/llm-router.service';
import type { LlmProviderName } from '../types/document-grounding.types';
import type { IocContextJudgment, IocEntity } from './ioc.types';

const BATCH_SIZE = 35;

const IocContextBatchSchema = z.object({
  judgments: z.array(
    z.object({
      id: z.string().describe('对应输入的 IOC id'),
      verdict: z.enum([
        'malicious',
        'suspicious',
        'benign',
        'victim',
        'example',
        'reference',
        'unknown',
      ]),
      role: z.enum([
        'c2',
        'download',
        'phishing',
        'exfil',
        'sample_hash',
        'dropped_file',
        'scanner',
        'url_host',
        'email_domain',
        'infrastructure',
        'other',
      ]),
      malwareFamily: z.string().nullable().optional(),
      threatActor: z.string().nullable().optional(),
      reason: z.string().describe('一句话判定依据'),
    }),
  ),
});

/**
 * E7 语境判定服务（按技术设计 v1.1 §7.10）：
 * 只把去重后的 IOC 及其局部 3 行上下文批量发给大模型（每批 35 条），
 * 判定 malicious/benign/reference 等 verdict 与 c2/download/sample_hash 等 role，
 * 避免向大模型灌入整篇长文档。
 */
@Injectable()
export class IocContextService {
  private readonly logger: LoggerApi;

  constructor(
    private readonly llmRouter: LlmRouterService,
    logger: AppLogger,
  ) {
    this.logger = logger.forContext(IocContextService.name);
  }

  async enrichContext(
    iocs: IocEntity[],
    provider?: LlmProviderName,
  ): Promise<{ used: boolean; iocs: IocEntity[] }> {
    if (iocs.length === 0) return { used: false, iocs };
    if (!this.llmRouter.isConfigured('extraction', provider)) {
      this.logger.info('skipping E7 IOC context judgment because LLM API key is not configured');
      return { used: false, iocs };
    }

    const model = this.llmRouter
      .getChatModel('extraction', { provider, temperature: 0 })
      .withStructuredOutput(IocContextBatchSchema);

    const judgmentById = new Map<string, IocContextJudgment>();
    let anyBatchSucceeded = false;

    for (let i = 0; i < iocs.length; i += BATCH_SIZE) {
      const batch = iocs.slice(i, i + BATCH_SIZE);
      const payload = batch.map((ioc) => ({
        id: ioc.id,
        type: ioc.type,
        value: ioc.value,
        tags: ioc.tags,
        localContext: ioc.occurrences[0]?.localContext ?? ioc.occurrences[0]?.raw ?? '',
      }));

      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- sequential batches prevent free-tier/GPU rate limit spikes.
        const output = await model.invoke([
          [
            'system',
            '你是威胁情报分析专家。请根据每个 IOC 的局部上下文判定其语境角色（verdict 与 role）。' +
              '注意区分：恶意攻击设施（malicious）、公开参考/政策链接（reference）、受害方资产（victim）、文档示例（example）。' +
              '严禁修改 IOC 值，仅对传入的每个 id 输出判定结果。',
          ],
          ['human', JSON.stringify(payload, null, 2)],
        ]);

        anyBatchSucceeded = true;
        for (const item of output.judgments) {
          judgmentById.set(item.id, {
            verdict: item.verdict,
            role: item.role,
            malwareFamily: item.malwareFamily ?? null,
            threatActor: item.threatActor ?? null,
            reason: item.reason,
          });
        }
      } catch (error) {
        this.logger.warn(
          'E7 IOC context judgment batch failed; degrading to rule-only output for batch',
          {
            batchStart: i,
            batchSize: batch.length,
            error: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }

    return {
      used: anyBatchSucceeded,
      iocs: iocs.map((ioc) => ({
        ...ioc,
        context: judgmentById.get(ioc.id),
      })),
    };
  }
}
