import type {
  DocumentFormat,
  DocumentParserType,
  ParsedDocument,
} from '../types/document-grounding.types';

export interface DocumentParseInput {
  documentId: string;
  fileFormat: DocumentFormat;
  mimeType?: string;
  buffer: Buffer;
}

export interface DocumentParserProvider {
  readonly parserType: DocumentParserType;
  readonly supportedFormats: readonly DocumentFormat[];
  parse(input: DocumentParseInput): Promise<ParsedDocument>;
}
