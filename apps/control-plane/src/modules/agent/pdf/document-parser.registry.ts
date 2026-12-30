import { BadRequestException, Injectable } from '@nestjs/common';
import { AppConfigService } from '@nova-cbb/config';
import type {
  DocumentFormat,
  DocumentParserType,
  ParsedDocument,
} from '../types/document-grounding.types';
import type { DocumentParseInput } from './document-parser.interface';
import { HttpOcrLayoutParser } from './http-ocr-layout.parser';
import { PdfJsParser } from './pdfjs.parser';
import { PlainTextParser } from './plain-text.parser';

/**
 * 多格式、多引擎文档解析注册中心：
 * 支持按文件格式自动选默认解析器，也支持调用方显式指定引擎（如 mineru / paddleocr / glm-layout）进行验证对比。
 */
@Injectable()
export class DocumentParserRegistry {
  constructor(
    private readonly appConfig: AppConfigService,
    private readonly pdfJsParser: PdfJsParser,
    private readonly plainTextParser: PlainTextParser,
    private readonly httpOcrParser: HttpOcrLayoutParser,
  ) {}

  resolveParserType(
    fileFormat: DocumentFormat,
    requested?: DocumentParserType,
  ): DocumentParserType {
    if (requested) return requested;

    if (fileFormat === 'text' || fileFormat === 'markdown' || fileFormat === 'html') {
      return 'plain-text';
    }

    const configuredDefault = this.appConfig.current.ocr.defaultProvider;
    if (fileFormat === 'pdf') return configuredDefault;

    // 非 PDF（如图片、Word、Excel、PPT）默认走外部 OCR/版面解析；若默认配置仍是 pdfjs，则回退到 http 引擎。
    return configuredDefault === 'pdfjs' ? 'http' : configuredDefault;
  }

  async parse(
    input: DocumentParseInput,
    requestedParser?: DocumentParserType,
  ): Promise<ParsedDocument> {
    const parserType = this.resolveParserType(input.fileFormat, requestedParser);

    switch (parserType) {
      case 'pdfjs':
        if (input.fileFormat !== 'pdf') {
          throw new BadRequestException(
            `Parser "pdfjs" only supports "pdf" format, received "${input.fileFormat}"`,
          );
        }
        return this.pdfJsParser.parse(input);
      case 'plain-text':
        if (!this.plainTextParser.supportedFormats.includes(input.fileFormat as 'text')) {
          throw new BadRequestException(
            `Parser "plain-text" does not support format "${input.fileFormat}"`,
          );
        }
        return this.plainTextParser.parse(input);
      case 'http':
      case 'mineru':
      case 'paddleocr':
      case 'glm-layout':
        return this.httpOcrParser.parseWithEngine(parserType, input);
    }
  }
}
