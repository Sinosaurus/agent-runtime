import { Injectable } from '@nestjs/common';
import type { DocumentBlock, ParsedDocument } from '../types/document-grounding.types';
import type { DocumentParseInput, DocumentParserProvider } from './document-parser.interface';

/**
 * 纯文本 / Markdown / HTML 解析器：按行/段落切块并记录精确字符偏移与行号定位器（text_range）。
 */
@Injectable()
export class PlainTextParser implements DocumentParserProvider {
  readonly parserType = 'plain-text' as const;
  readonly supportedFormats = ['text', 'markdown', 'html'] as const;

  async parse(input: DocumentParseInput): Promise<ParsedDocument> {
    const content = input.buffer.toString('utf8');
    const lines = content.split(/\r?\n/);
    const blocks: DocumentBlock[] = [];
    let offset = 0;

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i] ?? '';
      const trimmed = rawLine.trim();
      const startOffset = offset;
      const endOffset = startOffset + rawLine.length;
      offset = endOffset + 1;

      if (!trimmed) continue;

      const isHeading = input.fileFormat === 'markdown' && /^#{1,6}\s+/.test(trimmed);
      blocks.push({
        blockId: `l${i + 1}`,
        unitIndex: 1,
        type: isHeading ? 'heading' : 'text',
        text: trimmed,
        locator: {
          kind: 'text_range',
          startOffset,
          endOffset,
          startLine: i + 1,
          endLine: i + 1,
        },
      });
    }

    return {
      documentId: input.documentId,
      fileFormat: input.fileFormat,
      mimeType: input.mimeType,
      unitCount: 1,
      units: [{ index: 1, label: 'text' }],
      blocks,
      parser: this.parserType,
      parserVersion: '1.0.0',
    };
  }
}
