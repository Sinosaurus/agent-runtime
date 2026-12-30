import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type {
  DocumentFormat,
  DocumentParserType,
  LlmProviderName,
} from '../types/document-grounding.types';

const DOCUMENT_FORMATS: DocumentFormat[] = [
  'pdf',
  'image',
  'docx',
  'xlsx',
  'pptx',
  'markdown',
  'text',
  'html',
];

const PARSER_TYPES: DocumentParserType[] = [
  'pdfjs',
  'plain-text',
  'http',
  'mineru',
  'paddleocr',
  'glm-layout',
];

export class ExtractionFieldSpecDto {
  @ApiProperty({ example: 'contractAmount' })
  @IsString()
  @MinLength(1)
  key!: string;

  @ApiProperty({ example: '合同总金额' })
  @IsString()
  @MinLength(1)
  label!: string;

  @ApiProperty({ example: '提取文档中约定的含税总金额' })
  @IsString()
  @MinLength(1)
  description!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  required?: boolean;
}

export class ExtractDocumentDto {
  @ApiProperty({ example: 'doc-2026-001' })
  @IsString()
  @MinLength(1)
  documentId!: string;

  @ApiPropertyOptional({ enum: DOCUMENT_FORMATS, default: 'pdf' })
  @IsOptional()
  @IsIn(DOCUMENT_FORMATS)
  fileFormat?: DocumentFormat;

  @ApiPropertyOptional({ example: 'application/pdf' })
  @IsOptional()
  @IsString()
  mimeType?: string;

  @ApiPropertyOptional({ description: '文件内容的 base64 编码' })
  @IsOptional()
  @IsString()
  fileBase64?: string;

  @ApiPropertyOptional({ description: '已上传到 MinIO 的文件对象键' })
  @IsOptional()
  @IsString()
  minioObjectKey?: string;

  @ApiPropertyOptional({ enum: PARSER_TYPES, description: '显式指定本次解析引擎' })
  @IsOptional()
  @IsIn(PARSER_TYPES)
  parserType?: DocumentParserType;

  @ApiProperty({ type: [ExtractionFieldSpecDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ExtractionFieldSpecDto)
  fields!: ExtractionFieldSpecDto[];

  @ApiPropertyOptional({ enum: ['deepseek', 'glm', 'gemini', 'vllm'] })
  @IsOptional()
  @IsIn(['deepseek', 'glm', 'gemini', 'vllm'])
  provider?: LlmProviderName;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enableVision?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  syncToBusiness?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  recipientId?: string;
}

export class CompareParsersDto {
  @ApiProperty({ example: 'doc-2026-001' })
  @IsString()
  @MinLength(1)
  documentId!: string;

  @ApiPropertyOptional({ enum: DOCUMENT_FORMATS, default: 'pdf' })
  @IsOptional()
  @IsIn(DOCUMENT_FORMATS)
  fileFormat?: DocumentFormat;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  mimeType?: string;

  @ApiPropertyOptional({ description: '文件内容的 base64 编码' })
  @IsOptional()
  @IsString()
  fileBase64?: string;

  @ApiPropertyOptional({ description: '已上传到 MinIO 的文件对象键' })
  @IsOptional()
  @IsString()
  minioObjectKey?: string;

  @ApiProperty({
    enum: PARSER_TYPES,
    isArray: true,
    example: ['pdfjs', 'mineru', 'paddleocr'],
    description: '并发评测对比的解析引擎列表',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsIn(PARSER_TYPES, { each: true })
  parsers!: DocumentParserType[];

  @ApiProperty({ type: [ExtractionFieldSpecDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ExtractionFieldSpecDto)
  fields!: ExtractionFieldSpecDto[];

  @ApiPropertyOptional({ enum: ['deepseek', 'glm', 'gemini', 'vllm'] })
  @IsOptional()
  @IsIn(['deepseek', 'glm', 'gemini', 'vllm'])
  provider?: LlmProviderName;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enableVision?: boolean;
}

export class LocateDocumentDto {
  @ApiPropertyOptional({
    description: '传入历史解析的 parseRunId，直接基于持久化索引反推位置，无需重新上传和解析',
  })
  @IsOptional()
  @IsUUID()
  parseRunId?: string;

  @ApiPropertyOptional({ example: 'doc-2026-001' })
  @IsOptional()
  @IsString()
  documentId?: string;

  @ApiPropertyOptional({ enum: DOCUMENT_FORMATS, default: 'pdf' })
  @IsOptional()
  @IsIn(DOCUMENT_FORMATS)
  fileFormat?: DocumentFormat;

  @ApiPropertyOptional({ description: '文件内容的 base64 编码' })
  @IsOptional()
  @IsString()
  fileBase64?: string;

  @ApiPropertyOptional({ description: '已上传到 MinIO 的文件对象键' })
  @IsOptional()
  @IsString()
  minioObjectKey?: string;

  @ApiPropertyOptional({ enum: PARSER_TYPES })
  @IsOptional()
  @IsIn(PARSER_TYPES)
  parserType?: DocumentParserType;

  @ApiProperty({ type: [String], example: ['人民币 1,200,000 元'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  queries!: string[];
}

export class ExtractIocDto {
  @ApiProperty({ example: 'apt-yearbook-2023' })
  @IsString()
  @MinLength(1)
  documentId!: string;

  @ApiPropertyOptional({ description: '复用历史 parseRunId 重跑规则，无需重复 OCR' })
  @IsOptional()
  @IsUUID()
  parseRunId?: string;

  @ApiPropertyOptional({ enum: DOCUMENT_FORMATS, default: 'pdf' })
  @IsOptional()
  @IsIn(DOCUMENT_FORMATS)
  fileFormat?: DocumentFormat;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  mimeType?: string;

  @ApiPropertyOptional({ description: '文件内容的 base64 编码' })
  @IsOptional()
  @IsString()
  fileBase64?: string;

  @ApiPropertyOptional({ description: 'MinIO 中已上传的对象键' })
  @IsOptional()
  @IsString()
  minioObjectKey?: string;

  @ApiPropertyOptional({ enum: PARSER_TYPES })
  @IsOptional()
  @IsIn(PARSER_TYPES)
  parserType?: DocumentParserType;

  @ApiPropertyOptional({ default: true, description: '是否启用 E7 大模型批量语境判定' })
  @IsOptional()
  @IsBoolean()
  enableContextJudge?: boolean;

  @ApiPropertyOptional({ default: true, description: '是否输出完整 URL 类型' })
  @IsOptional()
  @IsBoolean()
  includeUrls?: boolean;

  @ApiPropertyOptional({ type: [String], description: '自定义良性白名单域名' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  allowlistDomains?: string[];

  @ApiPropertyOptional({ enum: ['deepseek', 'glm', 'gemini', 'vllm'] })
  @IsOptional()
  @IsIn(['deepseek', 'glm', 'gemini', 'vllm'])
  provider?: LlmProviderName;
}
