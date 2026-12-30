import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { isLocalStandaloneMode } from '@nova-cbb/config';
import { MinioModule } from '../../infra/minio/minio.module';
import { BusinessModule } from '../business/business.module';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { PdfAgentGraph } from './graph/pdf-agent.graph';
import { IocContextService } from './ioc/ioc-context.service';
import { IocRulesEngine } from './ioc/ioc-rules.engine';
import { LlmRouterService } from './llm/llm-router.service';
import { DocumentParserRegistry } from './pdf/document-parser.registry';
import { HttpOcrLayoutParser } from './pdf/http-ocr-layout.parser';
import { LocatorGrounder } from './pdf/locator-grounder';
import { PdfJsParser } from './pdf/pdfjs.parser';
import { PlainTextParser } from './pdf/plain-text.parser';
import { VisionEnricherService } from './pdf/vision-enricher.service';
import { DocumentExtractionResultEntity } from './persistence/document-extraction-result.entity';
import { DocumentParseBlockEntity } from './persistence/document-parse-block.entity';
import { DocumentParseRunEntity } from './persistence/document-parse-run.entity';
import { ParseRunRepository } from './persistence/parse-run.repository';

const isLocalStandalone = isLocalStandaloneMode();

/**
 * 独立智能体模块：封装规则优先 IOC 抽取流水线（E1-E5/E7/E9）、LangGraph 通用抽取编排、
 * DeepSeek / GLM / Gemini / vLLM(Qwen3-VL) 路由、多格式多引擎解析与按次绑定持久化。
 */
@Module({
  imports: [
    ...(isLocalStandalone
      ? []
      : [
          TypeOrmModule.forFeature([
            DocumentParseRunEntity,
            DocumentParseBlockEntity,
            DocumentExtractionResultEntity,
          ]),
          MinioModule,
        ]),
    BusinessModule,
  ],
  controllers: [AgentController],
  providers: [
    LlmRouterService,
    LocatorGrounder,
    IocRulesEngine,
    IocContextService,
    PdfJsParser,
    PlainTextParser,
    HttpOcrLayoutParser,
    DocumentParserRegistry,
    VisionEnricherService,
    ParseRunRepository,
    PdfAgentGraph,
    AgentService,
  ],
  exports: [
    AgentService,
    IocRulesEngine,
    LocatorGrounder,
    LlmRouterService,
    DocumentParserRegistry,
  ],
})
export class AgentModule {}
