import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AgentService } from './agent.service';
import {
  CompareParsersDto,
  ExtractDocumentDto,
  ExtractIocDto,
  LocateDocumentDto,
} from './dto/extract-pdf.dto';
import type { IocExtractionResult } from './ioc/ioc.types';
import type { StoredParseRunDetail } from './persistence/parse-run.repository';
import type {
  DocumentCompareResult,
  DocumentExtractionResult,
  DocumentLocateResult,
} from './types/document-grounding.types';

@ApiTags('agent')
@ApiBearerAuth()
@Controller('agent/documents')
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  @Post('ioc-extract')
  @ApiOperation({
    summary:
      '首批 IOC 抽取流水线（规则为主、大模型批量语境判定为辅，精确到字符级 bbox，支持复用 parseRunId 免重跑 OCR）',
  })
  extractIocs(@Body() body: ExtractIocDto): Promise<IocExtractionResult> {
    return this.agentService.extractIocs(body);
  }

  @Post('extract')
  @ApiOperation({
    summary: '通用字段抽取：解析多格式文档、提取关键内容、反推原文定位并按次持久化',
  })
  extract(@Body() body: ExtractDocumentDto): Promise<DocumentExtractionResult> {
    return this.agentService.extractDocument(body);
  }

  @Post('compare')
  @ApiOperation({
    summary: '多 OCR / 解析引擎并排验证对比（同一文档并发执行多个引擎并各自持久化留痕）',
  })
  compare(@Body() body: CompareParsersDto): Promise<DocumentCompareResult> {
    return this.agentService.compareParsers(body);
  }

  @Post('locate')
  @ApiOperation({
    summary: '反推原文定位（支持传 parseRunId 直接查库秒级定位，或上传文件现场解析）',
  })
  locate(@Body() body: LocateDocumentDto): Promise<DocumentLocateResult> {
    return this.agentService.locateInDocument(body);
  }

  @Get('runs/:parseRunId')
  @ApiOperation({ summary: '按 parseRunId 查询该次解析绑定的提取结果与元信息' })
  getParseRun(
    @Param('parseRunId', ParseUUIDPipe) parseRunId: string,
  ): Promise<StoredParseRunDetail> {
    return this.agentService.getParseRun(parseRunId);
  }

  @Get('runs/:parseRunId/export')
  @ApiOperation({ summary: '导出指定 parseRunId 的提取结果（支持 json / csv）' })
  @ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'] })
  async exportParseRun(
    @Param('parseRunId', ParseUUIDPipe) parseRunId: string,
    @Query('format') format = 'json',
    @Res({ passthrough: true }) res: Response,
  ): Promise<StoredParseRunDetail | string> {
    if (format !== 'json' && format !== 'csv') {
      throw new BadRequestException('format must be json or csv');
    }

    if (format === 'csv') {
      const csv = await this.agentService.exportParseRunAsCsv(parseRunId);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="parse-run-${parseRunId}.csv"`);
      return csv;
    }

    return this.agentService.getParseRun(parseRunId);
  }
}
