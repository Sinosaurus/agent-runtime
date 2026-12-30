import { LocatorGrounder, mergeBBoxes } from '../pdf/locator-grounder';
import type { ParsedDocument } from '../types/document-grounding.types';

const samplePdfDoc: ParsedDocument = {
  documentId: 'contract-001',
  fileFormat: 'pdf',
  unitCount: 2,
  parser: 'mineru',
  units: [
    { index: 1, width: 595, height: 842 },
    { index: 2, width: 595, height: 842 },
  ],
  blocks: [
    {
      blockId: 'p1_b1',
      unitIndex: 1,
      type: 'text',
      text: '采购合同（编号：HT-2026-0098）',
      locator: { kind: 'bbox', page: 1, bbox: [0.1, 0.08, 0.6, 0.12] },
    },
    {
      blockId: 'p1_b2',
      unitIndex: 1,
      type: 'table_cell',
      text: '含税总金额：人民币 1,280,000.00',
      locator: { kind: 'bbox', page: 1, bbox: [0.12, 0.35, 0.55, 0.39] },
    },
    {
      blockId: 'p1_b3',
      unitIndex: 1,
      type: 'table_cell',
      text: '元（大写：壹佰贰拾捌万元整）',
      locator: { kind: 'bbox', page: 1, bbox: [0.55, 0.35, 0.88, 0.39] },
    },
    {
      blockId: 'p2_b1',
      unitIndex: 2,
      type: 'image',
      text: '',
      visionText: '甲方签章：星辰科技有限公司 2026年11月28日',
      locator: { kind: 'bbox', page: 2, bbox: [0.5, 0.72, 0.85, 0.86] },
    },
  ],
};

const sampleExcelDoc: ParsedDocument = {
  documentId: 'budget-2026',
  fileFormat: 'xlsx',
  unitCount: 1,
  parser: 'http',
  units: [{ index: 1, label: '报价明细' }],
  blocks: [
    {
      blockId: 's1_c1',
      unitIndex: 1,
      type: 'table_cell',
      text: '年度预算合计：3,500,000 元',
      locator: { kind: 'spreadsheet_cell', sheet: '报价明细', row: 14, col: 3, cellRef: 'C14' },
    },
  ],
};

describe('LocatorGrounder', () => {
  const grounder = new LocatorGrounder();

  it('matches exact quote in PDF and returns normalized bbox + locator', () => {
    const citations = grounder.ground({
      document: samplePdfDoc,
      sourceBlockIds: ['p1_b1'],
      exactQuote: 'HT-2026-0098',
    });

    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      unitIndex: 1,
      page: 1,
      blockIds: ['p1_b1'],
      mergedBbox: [0.1, 0.08, 0.6, 0.12],
      confidence: 1,
      matchStrategy: 'exact',
    });
  });

  it('merges minimal adjacent table_cell blocks when quote spans across blocks', () => {
    const citations = grounder.ground({
      document: samplePdfDoc,
      exactQuote: '人民币 1,280,000.00 元（大写：壹佰贰拾捌万元整）',
    });

    expect(citations).toHaveLength(1);
    expect(citations[0]?.blockIds).toEqual(['p1_b2', 'p1_b3']);
    expect(citations[0]?.mergedBbox).toEqual([0.12, 0.35, 0.88, 0.39]);
    expect(citations[0]?.matchStrategy).toBe('normalized');
  });

  it('locates content inside GLM vision-enriched image blocks', () => {
    const citations = grounder.ground({
      document: samplePdfDoc,
      exactQuote: '星辰科技有限公司',
    });

    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      page: 2,
      blockIds: ['p2_b1'],
      mergedBbox: [0.5, 0.72, 0.85, 0.86],
    });
  });

  it('locates content in non-PDF spreadsheet documents using spreadsheet_cell locator', () => {
    const citations = grounder.ground({
      document: sampleExcelDoc,
      exactQuote: '3,500,000 元',
    });

    expect(citations).toHaveLength(1);
    expect(citations[0]?.mergedBbox).toBeUndefined();
    expect(citations[0]?.locators).toEqual([
      { kind: 'spreadsheet_cell', sheet: '报价明细', row: 14, col: 3, cellRef: 'C14' },
    ]);
  });

  it('merges multiple bounding boxes into encompassing rectangle', () => {
    expect(
      mergeBBoxes([
        [0.1, 0.2, 0.4, 0.3],
        [0.3, 0.25, 0.8, 0.5],
      ]),
    ).toEqual([0.1, 0.2, 0.8, 0.5]);
  });
});
