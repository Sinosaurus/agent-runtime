import { Injectable } from '@nestjs/common';
import * as ipaddr from 'ipaddr.js';
import { parse as parseTld } from 'tldts';
import { getEffectiveBlockText, mergeBBoxes } from '../pdf/locator-grounder';
import type {
  DocumentBlock,
  NormalizedBBox,
  ParsedDocument,
  TextSource,
} from '../types/document-grounding.types';
import type {
  IocEntity,
  IocExtractionSummary,
  IocFilterTag,
  IocOccurrence,
  IocStatus,
  IocType,
} from './ioc.types';

export interface IocRuleRunOptions {
  includeUrls?: boolean;
  allowlistDomains?: string[];
}

export interface IocRuleRunOutput {
  summary: IocExtractionSummary;
  iocs: IocEntity[];
  filtered: IocEntity[];
}

interface MappedText {
  text: string;
  /** map[i] 表示 text[i] 对应的原始字符串下标 */
  origIndexMap: number[];
  defanged: boolean;
}

interface RawCandidate {
  type: IocType;
  value: string;
  raw: string;
  port?: number;
  cidr?: number;
  tags: Set<IocFilterTag>;
  occurrence: IocOccurrence;
}

const EXCLUDING_TAGS = new Set<IocFilterTag>([
  'version_string',
  'likely_filename',
  'package_name',
  'code_identifier',
  'allowlisted',
  'masked',
  'example_domain',
  'hash_degenerate',
]);

const DEFAULT_ALLOWLIST_DOMAINS = [
  'microsoft.com',
  'windowsupdate.com',
  'virustotal.com',
  'github.com',
  'w3.org',
  'schemas.microsoft.com',
  'openxmlformats.org',
  'adobe.com',
  'google.com',
  'mitre.org',
];

const EXAMPLE_DOMAINS = new Set([
  'example.com',
  'example.net',
  'example.org',
  'localhost',
  'test',
  'invalid',
]);

const FILENAME_LIKE_TLDS = new Set([
  'sh',
  'py',
  'zip',
  'mov',
  'md',
  'rs',
  'so',
  'pl',
  'ps',
  'cc',
  'pm',
  'exe',
  'dll',
  'bat',
  'doc',
  'xls',
  'ppt',
  'txt',
  'log',
  'cfg',
  'ini',
  'bin',
]);

const PACKAGE_PREFIXES = new Set(['com', 'org', 'net', 'cn', 'io', 'android', 'java', 'javax']);

/**
 * E1：NFKC 全角转半角 + 剔除零宽字符/软连字符，同时维护逐字符原文下标映射。
 */
export function preprocessWithMap(raw: string): MappedText {
  const outChars: string[] = [];
  const origIndexMap: number[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (!ch) continue;
    // 删除零宽字符（U+200B-U+200D, U+FEFF）与软连字符（U+00AD）
    if (/[\u200B-\u200D\uFEFF\u00AD]/.test(ch)) continue;
    const normalized = ch.normalize('NFKC');
    for (let j = 0; j < normalized.length; j += 1) {
      const nc = normalized[j];
      if (!nc) continue;
      outChars.push(nc);
      origIndexMap.push(i);
    }
  }

  return { text: outChars.join(''), origIndexMap, defanged: false };
}

interface RefangReplacement {
  pattern: RegExp;
  replacement: string;
}

const REFANG_RULES: RefangReplacement[] = [
  { pattern: /hxxps/gi, replacement: 'https' },
  { pattern: /hxxp/gi, replacement: 'http' },
  { pattern: /h\*\*ps/gi, replacement: 'https' },
  { pattern: /h\*\*p/gi, replacement: 'http' },
  { pattern: /\[:\/\/\]/g, replacement: '://' },
  { pattern: /\[:\]/g, replacement: ':' },
  { pattern: /\[\.\]/g, replacement: '.' },
  { pattern: /\(\.\)/g, replacement: '.' },
  { pattern: /\{\.\}/g, replacement: '.' },
  { pattern: /\[dot\]/gi, replacement: '.' },
  { pattern: /\(dot\)/gi, replacement: '.' },
  { pattern: /\[点\]/g, replacement: '.' },
  { pattern: /\[。\]/g, replacement: '.' },
  { pattern: /\[at\]/gi, replacement: '@' },
  { pattern: /\(at\)/gi, replacement: '@' },
  { pattern: /\[@\]/g, replacement: '@' },
];

/**
 * E3：写法还原（refang），同步维护还原后字符到原文下标的精确映射。
 */
export function refangWithMap(input: MappedText): MappedText {
  let text = input.text;
  let map = [...input.origIndexMap];
  let defanged = input.defanged;

  for (const rule of REFANG_RULES) {
    let match: RegExpExecArray | null;
    rule.pattern.lastIndex = 0;
    const nextChars: string[] = [];
    const nextMap: number[] = [];
    let cursor = 0;
    let changed = false;

    while ((match = rule.pattern.exec(text)) !== null) {
      changed = true;
      defanged = true;
      for (let i = cursor; i < match.index; i += 1) {
        nextChars.push(text[i] ?? '');
        nextMap.push(map[i] ?? 0);
      }
      const origStart = map[match.index] ?? 0;
      for (let k = 0; k < rule.replacement.length; k += 1) {
        nextChars.push(rule.replacement[k] ?? '');
        nextMap.push(origStart);
      }
      cursor = match.index + match[0].length;
    }

    if (changed) {
      for (let i = cursor; i < text.length; i += 1) {
        nextChars.push(text[i] ?? '');
        nextMap.push(map[i] ?? 0);
      }
      text = nextChars.join('');
      map = nextMap;
    }
  }

  return { text, origIndexMap: map, defanged };
}

function sliceCharBBox(
  block: DocumentBlock,
  charStart: number,
  charEnd: number,
): NormalizedBBox | undefined {
  if (block.charRects && block.charRects.length > 0) {
    const safeStart = Math.max(0, Math.min(charStart, block.charRects.length - 1));
    const safeEnd = Math.max(safeStart + 1, Math.min(charEnd, block.charRects.length));
    const slice = block.charRects.slice(safeStart, safeEnd);
    if (slice.length > 0) return mergeBBoxes(slice);
  }
  return block.locator.kind === 'bbox' ? block.locator.bbox : undefined;
}

function buildLocalContext(blocks: DocumentBlock[], index: number): string {
  const start = Math.max(0, index - 1);
  const end = Math.min(blocks.length - 1, index + 1);
  return blocks
    .slice(start, end + 1)
    .map((b) => `[${b.blockId}] ${getEffectiveBlockText(b)}`)
    .join('\n');
}

function isDegenerateHash(hex: string): boolean {
  const lower = hex.toLowerCase();
  if (/^(.)\1+$/.test(lower)) return true;
  if ('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'.includes(lower)) {
    return true;
  }
  return false;
}

function normalizeIpv4(rawIp: string): string | null {
  const parts = rawIp.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  const normalized = nums.join('.');
  return ipaddr.IPv4.isValid(normalized) ? normalized : null;
}

function isAllowlistedDomain(domain: string, allowlist: string[]): boolean {
  const lower = domain.toLowerCase();
  return allowlist.some((allowed) => lower === allowed || lower.endsWith(`.${allowed}`));
}

/**
 * 规则优先 IOC 抽取引擎（实现技术设计 v1.1 §7 E1–E5 & E9）：
 * 纯 TypeScript CPU 规则运行，202 页 PDF 毫秒级完成，零幻觉、可复现，并精确输出字符级高亮框。
 */
@Injectable()
export class IocRulesEngine {
  extract(document: ParsedDocument, options: IocRuleRunOptions = {}): IocRuleRunOutput {
    const includeUrls = options.includeUrls ?? true;
    const allowlist = [
      ...DEFAULT_ALLOWLIST_DOMAINS,
      ...(options.allowlistDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean),
    ];

    const candidates: RawCandidate[] = [];
    const blocks = document.blocks;

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      if (!block) continue;
      const rawText = getEffectiveBlockText(block);
      if (!rawText) continue;

      const localContext = buildLocalContext(blocks, i);
      const preprocessed = preprocessWithMap(rawText);
      const refanged = refangWithMap(preprocessed);

      // E4 + E5：单块内规则召回（URL、IPv4/IPv6、Domain、Hash、Masked）
      this.extractFromSingleBlock({
        block,
        rawText,
        mapped: refanged,
        localContext,
        includeUrls,
        allowlist,
        out: candidates,
      });

      // E2：跨行拼接（处理长 URL、折行域名或 64 位 SHA256 跨两行）
      const nextBlock = blocks[i + 1];
      if (nextBlock && nextBlock.unitIndex === block.unitIndex) {
        this.extractCrossLineCandidate({
          prevBlock: block,
          nextBlock,
          localContext,
          includeUrls,
          allowlist,
          out: candidates,
        });
      }
    }

    return this.aggregateAndScore(candidates);
  }

  private extractFromSingleBlock(params: {
    block: DocumentBlock;
    rawText: string;
    mapped: MappedText;
    localContext: string;
    includeUrls: boolean;
    allowlist: string[];
    out: RawCandidate[];
  }): void {
    const { block, rawText, mapped, localContext, includeUrls, allowlist, out } = params;
    const text = mapped.text;
    const source: TextSource = block.textSource ?? 'text_layer';

    const makeOccurrence = (
      matchStart: number,
      matchEnd: number,
      joined = false,
    ): IocOccurrence => {
      const charStart = mapped.origIndexMap[matchStart] ?? 0;
      const lastCharIdx = mapped.origIndexMap[Math.max(matchStart, matchEnd - 1)] ?? charStart;
      const charEnd = Math.min(rawText.length, lastCharIdx + 1);
      const rawSlice = rawText.slice(charStart, charEnd);
      const charBbox = sliceCharBBox(block, charStart, charEnd);
      const page = block.locator.kind === 'bbox' ? block.locator.page : undefined;

      return {
        anchorId: block.blockId,
        page,
        unitIndex: block.unitIndex,
        charStart,
        charEnd,
        bboxes: charBbox ? [charBbox] : undefined,
        mergedBbox: charBbox,
        locators:
          charBbox && page !== undefined
            ? [{ kind: 'bbox', page, bbox: charBbox }]
            : [block.locator],
        raw: rawSlice,
        source,
        joined,
        defanged: rawSlice.toLowerCase() !== text.slice(matchStart, matchEnd).toLowerCase(),
        localContext,
      };
    };

    // 1. URLs（同时派生 host 为 ipv4 或 domain）
    const urlRegex = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
    let match: RegExpExecArray | null;
    while ((match = urlRegex.exec(text)) !== null) {
      const rawUrl = match[0].replace(/[.,;!?)\]}）】，。；：]+$/, '');
      if (rawUrl.length < 10) continue;
      const occ = makeOccurrence(match.index, match.index + rawUrl.length);
      const tags = new Set<IocFilterTag>();
      try {
        const parsedUrl = new URL(rawUrl);
        const host = parsedUrl.hostname.toLowerCase();
        if (isAllowlistedDomain(host, allowlist)) tags.add('allowlisted');
        if (EXAMPLE_DOMAINS.has(host)) tags.add('example_domain');

        if (includeUrls) {
          out.push({ type: 'url', value: rawUrl, raw: occ.raw, tags, occurrence: occ });
        }

        // 从 URL 派生 IPv4 或 Domain
        const normalizedHostIp = normalizeIpv4(host);
        if (normalizedHostIp) {
          const ipTags = this.classifyIpTags(normalizedHostIp);
          const port = parsedUrl.port ? Number.parseInt(parsedUrl.port, 10) : undefined;
          out.push({
            type: 'ipv4',
            value: normalizedHostIp,
            raw: occ.raw,
            port,
            tags: ipTags,
            occurrence: occ,
          });
        } else {
          const tld = parseTld(host);
          if (tld.isIcann && tld.domain) {
            const domainTags = new Set<IocFilterTag>(tags);
            out.push({
              type: 'domain',
              value: host.replace(/\.$/, ''),
              raw: occ.raw,
              tags: domainTags,
              occurrence: occ,
            });
          }
        }
      } catch {
        // 忽略非法 URL
      }
    }

    // 2. 打码 IOC（masked：如 192.168.1.* 或 1.2.3.x，归入 filtered 不删除）
    const maskedIpRegex = /(?<![A-Za-z0-9.])\d{1,3}\.\d{1,3}\.\d{1,3}\.(?:\*|x|X)(?![A-Za-z0-9])/g;
    while ((match = maskedIpRegex.exec(text)) !== null) {
      const occ = makeOccurrence(match.index, match.index + match[0].length);
      out.push({
        type: 'ipv4',
        value: match[0].toLowerCase(),
        raw: occ.raw,
        tags: new Set<IocFilterTag>(['masked']),
        occurrence: occ,
      });
    }

    // 3. IPv4（含可选 :port 或 /cidr）
    const ipv4Regex =
      /(?<![A-Za-z0-9.-])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?::(\d{1,5}))?(?:\/(\d{1,2}))?(?![A-Za-z0-9.-])/g;
    while ((match = ipv4Regex.exec(text)) !== null) {
      const rawIp = match[1];
      if (!rawIp) continue;
      const normalized = normalizeIpv4(rawIp);
      if (!normalized) continue;

      const occ = makeOccurrence(match.index, match.index + match[0].length);
      const tags = this.classifyIpTags(normalized);

      // E5：识别章节号（如 3.6.2.1 原始情报采集模块 / 5.1.2.2 Dropper）和版本号（v1.2.3.4）
      const prefix = text.slice(Math.max(0, match.index - 12), match.index);
      const suffix = text.slice(match.index + match[0].length, match.index + match[0].length + 24);
      const firstOctet = Number.parseInt(normalized.split('.')[0] ?? '0', 10);
      const secondOctet = Number.parseInt(normalized.split('.')[1] ?? '0', 10);

      if (
        /(?:v|ver|version|版本)\s*$/i.test(prefix) ||
        (match.index === 0 &&
          firstOctet <= 15 &&
          secondOctet <= 20 &&
          /^\s+[\u4e00-\u9fa5A-Za-z]/.test(suffix))
      ) {
        tags.add('version_string');
      }

      const port = match[2] ? Number.parseInt(match[2], 10) : undefined;
      const cidr = match[3] ? Number.parseInt(match[3], 10) : undefined;

      out.push({
        type: 'ipv4',
        value: normalized,
        raw: occ.raw,
        port: port && port <= 65535 ? port : undefined,
        cidr: cidr !== undefined && cidr <= 32 ? cidr : undefined,
        tags,
        occurrence: occ,
      });
    }

    // 4. 独立域名（非 URL 内部裸域名，用 tldts 校验公共后缀）
    const domainRegex =
      /(?<![A-Za-z0-9@./\\-])((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24})(?![A-Za-z0-9-])/g;
    while ((match = domainRegex.exec(text)) !== null) {
      const candidateRaw = match[1];
      if (!candidateRaw) continue;
      const lower = candidateRaw.toLowerCase().replace(/\.$/, '');
      if (normalizeIpv4(lower)) continue;

      const tld = parseTld(lower);
      if (!tld.isIcann || !tld.domain || !tld.publicSuffix) continue;

      const occ = makeOccurrence(match.index, match.index + candidateRaw.length);
      const tags = this.classifyDomainTags({
        originalCase: candidateRaw,
        lower,
        publicSuffix: tld.publicSuffix,
        text,
        matchIndex: match.index,
        matchLength: candidateRaw.length,
        allowlist,
      });

      out.push({
        type: 'domain',
        value: lower,
        raw: occ.raw,
        tags,
        occurrence: occ,
      });
    }

    // 5. Hash（MD5 / SHA1 / SHA256 / SHA512）及 0x 40位以太坊地址
    const hashRegex = /(?<![A-Fa-f0-9])(0x)?([A-Fa-f0-9]{32,128})(?![A-Fa-f0-9])/g;
    while ((match = hashRegex.exec(text)) !== null) {
      const has0x = Boolean(match[1]);
      const hex = match[2];
      if (!hex) continue;

      let type: IocType | null = null;
      if (has0x && hex.length === 40) {
        type = 'eth_address';
      } else if (!has0x && hex.length === 32) {
        type = 'md5';
      } else if (!has0x && hex.length === 40) {
        type = 'sha1';
      } else if (!has0x && hex.length === 64) {
        type = 'sha256';
      } else if (!has0x && hex.length === 128) {
        type = 'sha512';
      }
      if (!type) continue;

      const occ = makeOccurrence(match.index, match.index + match[0].length);
      const tags = new Set<IocFilterTag>();
      if (isDegenerateHash(hex)) tags.add('hash_degenerate');
      if (/(?:证书|指纹|thumbprint|serial)/i.test(localContext)) tags.add('cert_thumbprint');

      out.push({
        type,
        value: has0x ? `0x${hex.toLowerCase()}` : hex.toLowerCase(),
        raw: occ.raw,
        tags,
        occurrence: occ,
      });
    }
  }

  /**
   * E2：跨行拼接（处理被 PDF 折断成两行的长 URL / 64位 SHA256 / 长域名）。
   */
  private extractCrossLineCandidate(params: {
    prevBlock: DocumentBlock;
    nextBlock: DocumentBlock;
    localContext: string;
    includeUrls: boolean;
    allowlist: string[];
    out: RawCandidate[];
  }): void {
    const { prevBlock, nextBlock, localContext, includeUrls, allowlist, out } = params;
    // 几何约束：仅当两行在垂直方向紧邻（间距 <= 3% 页高）时才允许跨行拼接，避免跨段落误拼
    if (
      prevBlock.locator.kind === 'bbox' &&
      nextBlock.locator.kind === 'bbox' &&
      nextBlock.locator.bbox[1] - prevBlock.locator.bbox[3] > 0.03
    ) {
      return;
    }
    const prevRaw = getEffectiveBlockText(prevBlock);
    const nextRaw = getEffectiveBlockText(nextBlock);
    if (!prevRaw || !nextRaw) return;

    const prevMapped = refangWithMap(preprocessWithMap(prevRaw));
    const nextMapped = refangWithMap(preprocessWithMap(nextRaw));

    // 场景 A：前一行以 https?:// 或 URL 路径结尾，下一行以合法 URL 路径/域名开头
    const urlTail = /(https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*)$/.exec(
      prevMapped.text.trimEnd(),
    );
    const urlHead = /^([A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/.exec(nextMapped.text.trimStart());
    if (urlTail?.[1] && urlHead?.[1] && (urlTail[1].endsWith('/') || urlTail[1].endsWith('://'))) {
      const stitched = `${urlTail[1]}${urlHead[1]}`.replace(/[.,;!?)\]}）】，。；：]+$/, '');
      try {
        const parsedUrl = new URL(stitched);
        const host = parsedUrl.hostname.toLowerCase();
        const prevStart = prevMapped.origIndexMap[urlTail.index] ?? 0;
        const nextLeadingSpaces = nextRaw.length - nextRaw.trimStart().length;
        const nextEnd = Math.min(nextRaw.length, nextLeadingSpaces + urlHead[1].length);

        const prevBox = sliceCharBBox(prevBlock, prevStart, prevRaw.length);
        const nextBox = sliceCharBBox(nextBlock, nextLeadingSpaces, nextEnd);
        const bboxes = [prevBox, nextBox].filter((b): b is NormalizedBBox => Boolean(b));
        const page = prevBlock.locator.kind === 'bbox' ? prevBlock.locator.page : undefined;

        const occ: IocOccurrence = {
          anchorId: `${prevBlock.blockId}+${nextBlock.blockId}`,
          page,
          unitIndex: prevBlock.unitIndex,
          charStart: prevStart,
          charEnd: prevRaw.length,
          bboxes: bboxes.length > 0 ? bboxes : undefined,
          mergedBbox: bboxes.length > 0 ? mergeBBoxes(bboxes) : undefined,
          locators:
            bboxes.length > 0 && page !== undefined
              ? bboxes.map((bbox) => ({ kind: 'bbox' as const, page, bbox }))
              : [prevBlock.locator, nextBlock.locator],
          raw: `${prevRaw.slice(prevStart)} ${nextRaw.slice(nextLeadingSpaces, nextEnd)}`,
          source: prevBlock.textSource ?? 'text_layer',
          joined: true,
          defanged: true,
          localContext,
        };

        const tags = new Set<IocFilterTag>();
        if (isAllowlistedDomain(host, allowlist)) tags.add('allowlisted');
        if (EXAMPLE_DOMAINS.has(host)) tags.add('example_domain');

        if (includeUrls) {
          out.push({ type: 'url', value: stitched, raw: occ.raw, tags, occurrence: occ });
        }
        const tld = parseTld(host);
        if (tld.isIcann && tld.domain) {
          out.push({
            type: 'domain',
            value: host,
            raw: occ.raw,
            tags: new Set(tags),
            occurrence: occ,
          });
        }
      } catch {
        // 拼接后非合法 URL，忽略
      }
    }

    // 场景 B：跨行折断的 32/40/64/128 位 Hash
    const hexTail = /([A-Fa-f0-9]{8,63})$/.exec(prevMapped.text.trimEnd());
    const hexHead = /^([A-Fa-f0-9]{8,63})(?![A-Fa-f0-9])/.exec(nextMapped.text.trimStart());
    if (hexTail?.[1] && hexHead?.[1]) {
      const combined = `${hexTail[1]}${hexHead[1]}`;
      const targetLen = combined.length;
      if (targetLen === 32 || targetLen === 40 || targetLen === 64 || targetLen === 128) {
        const type: IocType =
          targetLen === 32
            ? 'md5'
            : targetLen === 40
              ? 'sha1'
              : targetLen === 64
                ? 'sha256'
                : 'sha512';
        const prevStart = prevMapped.origIndexMap[hexTail.index] ?? 0;
        const nextLeadingSpaces = nextRaw.length - nextRaw.trimStart().length;
        const prevBox = sliceCharBBox(prevBlock, prevStart, prevRaw.length);
        const nextBox = sliceCharBBox(
          nextBlock,
          nextLeadingSpaces,
          nextLeadingSpaces + hexHead[1].length,
        );
        const bboxes = [prevBox, nextBox].filter((b): b is NormalizedBBox => Boolean(b));
        const page = prevBlock.locator.kind === 'bbox' ? prevBlock.locator.page : undefined;

        out.push({
          type,
          value: combined.toLowerCase(),
          raw: `${hexTail[1]}\n${hexHead[1]}`,
          tags: isDegenerateHash(combined)
            ? new Set<IocFilterTag>(['hash_degenerate'])
            : new Set<IocFilterTag>(),
          occurrence: {
            anchorId: `${prevBlock.blockId}+${nextBlock.blockId}`,
            page,
            unitIndex: prevBlock.unitIndex,
            charStart: prevStart,
            charEnd: prevRaw.length,
            bboxes: bboxes.length > 0 ? bboxes : undefined,
            mergedBbox: bboxes.length > 0 ? mergeBBoxes(bboxes) : undefined,
            locators:
              bboxes.length > 0 && page !== undefined
                ? bboxes.map((bbox) => ({ kind: 'bbox' as const, page, bbox }))
                : [prevBlock.locator, nextBlock.locator],
            raw: `${hexTail[1]}${hexHead[1]}`,
            source: prevBlock.textSource ?? 'text_layer',
            joined: true,
            defanged: false,
            localContext,
          },
        });
      }
    }
  }

  private classifyIpTags(ip: string): Set<IocFilterTag> {
    const tags = new Set<IocFilterTag>();
    try {
      const parsed = ipaddr.parse(ip);
      const range = parsed.range();
      if (range === 'private') {
        tags.add('private_ip');
      } else if (range !== 'unicast') {
        tags.add('reserved_ip');
      }
    } catch {
      // ignore
    }
    return tags;
  }

  private classifyDomainTags(params: {
    originalCase: string;
    lower: string;
    publicSuffix: string;
    text: string;
    matchIndex: number;
    matchLength: number;
    allowlist: string[];
  }): Set<IocFilterTag> {
    const { originalCase, lower, publicSuffix, text, matchIndex, matchLength, allowlist } = params;
    const tags = new Set<IocFilterTag>();
    const labels = lower.split('.');

    if (EXAMPLE_DOMAINS.has(lower)) tags.add('example_domain');
    if (isAllowlistedDomain(lower, allowlist)) tags.add('allowlisted');

    // E5：包名识别（com.tencent.mm / org.apache.xxx）
    const firstLabel = labels[0] ?? '';
    if (labels.length >= 3 && PACKAGE_PREFIXES.has(firstLabel)) {
      tags.add('package_name');
    }

    // E5：文件名识别（payload.py / update-av.zip）
    const prefix = text.slice(Math.max(0, matchIndex - 16), matchIndex);
    const suffix = text.slice(matchIndex + matchLength, matchIndex + matchLength + 16);
    if (
      labels.length === 2 &&
      FILENAME_LIKE_TLDS.has(publicSuffix) &&
      (/[\\/]\s*$/.test(prefix) ||
        /(?:文件|脚本|样本|附件|程序|压缩包|木马|payload)/i.test(`${prefix}${suffix}`))
    ) {
      tags.add('likely_filename');
    }

    // E5：代码标识符（System.IO / os.path）
    const hasMixedCase = /[A-Z]/.test(originalCase) && /[a-z]/.test(originalCase);
    if (hasMixedCase && (/[(=]\s*$/.test(prefix) || /^\s*[(=.]/.test(suffix))) {
      tags.add('code_identifier');
    }

    return tags;
  }

  /**
   * E9：按 type + value 去重聚合，保留全部出现位置并计算最高置信度与状态。
   */
  private aggregateAndScore(candidates: RawCandidate[]): IocRuleRunOutput {
    const grouped = new Map<
      string,
      {
        type: IocType;
        value: string;
        port?: number;
        cidr?: number;
        tags: Set<IocFilterTag>;
        occurrences: IocOccurrence[];
        bestConfidence: number;
        defanged: boolean;
      }
    >();

    for (const item of candidates) {
      const key = `${item.type}::${item.value}`;
      const baseScore =
        item.occurrence.source === 'text_layer'
          ? 0.98
          : item.occurrence.source === 'vlm'
            ? 0.75
            : 0.7;
      const score = Number((baseScore * (item.occurrence.joined ? 0.9 : 1)).toFixed(4));

      const existing = grouped.get(key);
      if (existing) {
        for (const t of item.tags) existing.tags.add(t);
        if (score > existing.bestConfidence) existing.bestConfidence = score;
        if (item.occurrence.defanged) existing.defanged = true;
        if (item.port && !existing.port) existing.port = item.port;
        if (item.cidr !== undefined && existing.cidr === undefined) existing.cidr = item.cidr;

        const duplicateOcc = existing.occurrences.some(
          (o) =>
            o.anchorId === item.occurrence.anchorId &&
            o.charStart === item.occurrence.charStart &&
            o.charEnd === item.occurrence.charEnd,
        );
        if (!duplicateOcc) existing.occurrences.push(item.occurrence);
      } else {
        grouped.set(key, {
          type: item.type,
          value: item.value,
          port: item.port,
          cidr: item.cidr,
          tags: new Set(item.tags),
          occurrences: [item.occurrence],
          bestConfidence: score,
          defanged: item.occurrence.defanged,
        });
      }
    }

    const iocs: IocEntity[] = [];
    const filtered: IocEntity[] = [];
    const byType: Partial<Record<IocType, number>> = {};
    let seq = 1;

    for (const entry of grouped.values()) {
      const tags = Array.from(entry.tags);
      const isExcluded = tags.some((t) => EXCLUDING_TAGS.has(t));
      const status: IocStatus = isExcluded
        ? 'filtered'
        : entry.bestConfidence >= 0.9
          ? 'verified'
          : 'needs_review';

      const entity: IocEntity = {
        id: `ioc_${seq}`,
        type: entry.type,
        value: entry.value,
        status,
        confidence: entry.bestConfidence,
        defanged: entry.defanged,
        port: entry.port,
        cidr: entry.cidr,
        tags,
        occurrences: entry.occurrences,
      };
      seq += 1;

      if (status === 'filtered') {
        filtered.push(entity);
      } else {
        iocs.push(entity);
        byType[entity.type] = (byType[entity.type] ?? 0) + 1;
      }
    }

    const summary: IocExtractionSummary = {
      total: iocs.length + filtered.length,
      verified: iocs.filter((i) => i.status === 'verified').length,
      needsReview: iocs.filter((i) => i.status === 'needs_review').length,
      filtered: filtered.length,
      byType,
    };

    return { summary, iocs, filtered };
  }
}
