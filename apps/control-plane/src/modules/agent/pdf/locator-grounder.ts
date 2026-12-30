import { Injectable } from '@nestjs/common';
import type {
  CitationMatchStrategy,
  DocumentBlock,
  GroundedCitation,
  NormalizedBBox,
  ParsedDocument,
} from '../types/document-grounding.types';

export interface GroundQueryInput {
  document: ParsedDocument;
  exactQuote?: string | null;
  sourceBlockIds?: string[];
  minFuzzyScore?: number;
}

export function normalizeForMatching(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\u00a0\u3000]+/g, '')
    .replace(/[，。；：、“”‘’（）()[\]【】《》<>—\-_·,.!?;:'"`~]/g, '');
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Number(value.toFixed(6))));
}

export function mergeBBoxes(bboxes: NormalizedBBox[]): NormalizedBBox {
  const first = bboxes[0];
  if (!first) return [0, 0, 0, 0];

  let x0 = first[0];
  let y0 = first[1];
  let x1 = first[2];
  let y1 = first[3];

  for (let i = 1; i < bboxes.length; i += 1) {
    const box = bboxes[i];
    if (!box) continue;
    if (box[0] < x0) x0 = box[0];
    if (box[1] < y0) y0 = box[1];
    if (box[2] > x1) x1 = box[2];
    if (box[3] > y1) y1 = box[3];
  }

  return [clamp01(x0), clamp01(y0), clamp01(x1), clamp01(y1)];
}

export function getEffectiveBlockText(block: DocumentBlock): string {
  if (block.text.trim() && block.visionText?.trim()) {
    return `${block.text.trim()} ${block.visionText.trim()}`;
  }
  return block.text.trim() || block.visionText?.trim() || '';
}

function toBigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  if (text.length < 2) {
    if (text.length === 1) map.set(text, 1);
    return map;
  }
  for (let i = 0; i < text.length - 1; i += 1) {
    const gram = text.slice(i, i + 2);
    map.set(gram, (map.get(gram) ?? 0) + 1);
  }
  return map;
}

export function computeTextSimilarity(query: string, candidate: string): number {
  if (!query || !candidate) return 0;
  if (candidate.includes(query)) return 1;

  const qGrams = toBigrams(query);
  const cGrams = toBigrams(candidate);
  let overlap = 0;
  let qTotal = 0;
  let cTotal = 0;

  for (const count of qGrams.values()) qTotal += count;
  for (const count of cGrams.values()) cTotal += count;
  for (const [gram, qCount] of qGrams.entries()) {
    const cCount = cGrams.get(gram);
    if (cCount) overlap += Math.min(qCount, cCount);
  }

  if (qTotal === 0 || cTotal === 0) return 0;
  const containment = overlap / qTotal;
  const dice = (2 * overlap) / (qTotal + cTotal);
  return Number((containment * 0.7 + dice * 0.3).toFixed(4));
}

function buildCitationsByUnit(
  blocks: DocumentBlock[],
  confidence: number,
  matchStrategy: CitationMatchStrategy,
): GroundedCitation[] {
  const byUnit = new Map<number, DocumentBlock[]>();
  for (const block of blocks) {
    const existing = byUnit.get(block.unitIndex);
    if (existing) {
      existing.push(block);
    } else {
      byUnit.set(block.unitIndex, [block]);
    }
  }

  const citations: GroundedCitation[] = [];
  for (const [unitIndex, unitBlocks] of Array.from(byUnit.entries()).toSorted(
    (a, b) => a[0] - b[0],
  )) {
    const locators = unitBlocks.map((b) => b.locator);
    const bboxLocators = locators.filter(
      (loc): loc is Extract<typeof loc, { kind: 'bbox' }> => loc.kind === 'bbox',
    );
    const bboxes = bboxLocators.length > 0 ? bboxLocators.map((loc) => loc.bbox) : undefined;

    citations.push({
      unitIndex,
      blockIds: unitBlocks.map((b) => b.blockId),
      locators,
      page: bboxLocators[0]?.page,
      bboxes,
      mergedBbox: bboxes ? mergeBBoxes(bboxes) : undefined,
      matchedText: unitBlocks.map((b) => getEffectiveBlockText(b)).join(' '),
      confidence,
      matchStrategy,
    });
  }
  return citations;
}

/**
 * 多格式确定性原文定位引擎：
 * 根据 sourceBlockIds 与 exactQuote，从 ParsedDocument 反推出精确的多态 SourceLocator
 * （PDF/图片自动附带 mergedBbox，Excel/Word/文本返回对应单元格/段落/行偏移定位）。
 */
@Injectable()
export class LocatorGrounder {
  ground(input: GroundQueryInput): GroundedCitation[] {
    const { document, exactQuote, sourceBlockIds = [], minFuzzyScore = 0.55 } = input;
    const blockById = new Map<string, DocumentBlock>(document.blocks.map((b) => [b.blockId, b]));
    const candidateBlocks = sourceBlockIds
      .map((id) => blockById.get(id))
      .filter((b): b is DocumentBlock => b !== undefined);

    const trimmedQuote = exactQuote?.trim() ?? '';
    if (!trimmedQuote) {
      return candidateBlocks.length > 0
        ? buildCitationsByUnit(candidateBlocks, 0.4, 'block-fallback')
        : [];
    }

    const searchScopes: DocumentBlock[][] =
      candidateBlocks.length > 0 ? [candidateBlocks, document.blocks] : [document.blocks];

    // 1. 精确子串匹配
    for (const scope of searchScopes) {
      const exactHits = scope.filter((b) => getEffectiveBlockText(b).includes(trimmedQuote));
      if (exactHits.length > 0) {
        return buildCitationsByUnit(exactHits, 1, 'exact');
      }
    }

    // 2. 归一化匹配（单块及最小相邻跨行/跨格窗口）
    const normalizedQuote = normalizeForMatching(trimmedQuote);
    if (normalizedQuote.length > 0) {
      for (const scope of searchScopes) {
        const singleHits = scope.filter((b) =>
          normalizeForMatching(getEffectiveBlockText(b)).includes(normalizedQuote),
        );
        if (singleHits.length > 0) {
          return buildCitationsByUnit(singleHits, 0.92, 'normalized');
        }

        const windowHit = this.findAdjacentWindowMatch(scope, normalizedQuote);
        if (windowHit.length > 0) {
          return buildCitationsByUnit(windowHit, 0.88, 'normalized');
        }
      }

      // 3. 模糊相似度匹配
      let bestScore = 0;
      let bestBlocks: DocumentBlock[] = [];
      for (const scope of searchScopes) {
        for (let i = 0; i < scope.length; i += 1) {
          const current = scope[i];
          if (!current) continue;
          const currentNorm = normalizeForMatching(getEffectiveBlockText(current));
          const singleScore = computeTextSimilarity(normalizedQuote, currentNorm);
          if (singleScore > bestScore) {
            bestScore = singleScore;
            bestBlocks = [current];
          }

          const next = scope[i + 1];
          if (next && next.unitIndex === current.unitIndex) {
            const pairScore = computeTextSimilarity(
              normalizedQuote,
              `${currentNorm}${normalizeForMatching(getEffectiveBlockText(next))}`,
            );
            if (pairScore > bestScore) {
              bestScore = pairScore;
              bestBlocks = [current, next];
            }
          }
        }
        if (bestScore >= minFuzzyScore) break;
      }

      if (bestScore >= minFuzzyScore && bestBlocks.length > 0) {
        return buildCitationsByUnit(bestBlocks, bestScore, 'fuzzy');
      }
    }

    // 4. 兜底
    if (candidateBlocks.length > 0) {
      return buildCitationsByUnit(candidateBlocks, 0.35, 'block-fallback');
    }

    return [];
  }

  private findAdjacentWindowMatch(
    blocks: DocumentBlock[],
    normalizedQuote: string,
  ): DocumentBlock[] {
    const maxWindow = 4;
    for (let windowSize = 2; windowSize <= maxWindow; windowSize += 1) {
      for (let start = 0; start + windowSize <= blocks.length; start += 1) {
        const slice = blocks.slice(start, start + windowSize);
        const first = slice[0];
        if (!first || slice.some((b) => b.unitIndex !== first.unitIndex)) continue;

        const combined = slice.map((b) => normalizeForMatching(getEffectiveBlockText(b))).join('');
        if (combined.includes(normalizedQuote)) {
          return slice;
        }
      }
    }
    return [];
  }
}
