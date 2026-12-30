import { IocRulesEngine, preprocessWithMap, refangWithMap } from '../ioc/ioc-rules.engine';
import { estimateSegmentCharRects } from '../pdf/pdfjs.parser';
import type { ParsedDocument } from '../types/document-grounding.types';

function makeLineBlock(
  blockId: string,
  page: number,
  text: string,
  bbox: [number, number, number, number],
) {
  return {
    blockId,
    unitIndex: page,
    type: 'text' as const,
    textSource: 'text_layer' as const,
    text,
    charRects: estimateSegmentCharRects(text, bbox),
    locator: { kind: 'bbox' as const, page, bbox },
  };
}

describe('IocRulesEngine (v1.1 E1-E5 & E9)', () => {
  const engine = new IocRulesEngine();

  it('normalizes full-width characters and strips zero-width chars while preserving index map', () => {
    const raw = '访问\u200b１９２．１６８．１．１０';
    const mapped = preprocessWithMap(raw);
    expect(mapped.text).toBe('访问192.168.1.10');
    expect(mapped.origIndexMap[2]).toBe(3);
  });

  it('refangs Chinese/English defanged IOCs while preserving raw indices', () => {
    const raw = 'CnC为 hxxp[:]//evil[。]example-c2[.]site/gate.php';
    const refanged = refangWithMap(preprocessWithMap(raw));
    expect(refanged.text).toBe('CnC为 http://evil.example-c2.site/gate.php');
    expect(refanged.defanged).toBe(true);
  });

  it('extracts defanged URLs, IPs, cross-line URLs, and MD5/SHA256 with char-level bbox while filtering false positives', () => {
    const doc: ParsedDocument = {
      documentId: 'apt-sample',
      fileFormat: 'pdf',
      unitCount: 2,
      parser: 'pdfjs',
      units: [
        { index: 1, width: 595, height: 842 },
        { index: 2, width: 595, height: 842 },
      ],
      blocks: [
        makeLineBlock('p1_b1', 1, '3.6.2.1 原始情报采集模块', [0.1, 0.1, 0.5, 0.12]),
        makeLineBlock(
          'p1_b2',
          1,
          '发现恶意程序 payload.py 和安卓包 com.tencent.mm',
          [0.1, 0.15, 0.8, 0.17],
        ),
        makeLineBlock(
          'p1_b3',
          1,
          '回连地址为 http[:]//45.146.165.91:8080/upld/ ，内网跳板 10.0.1.5',
          [0.1, 0.2, 0.9, 0.22],
        ),
        makeLineBlock(
          'p1_b4',
          1,
          '打码示例 192.168.1.* 与参考链接 https://github.com/test/repo',
          [0.1, 0.25, 0.9, 0.27],
        ),
        makeLineBlock('p1_b5', 1, '网络设施包括 hxxp[:]//', [0.1, 0.3, 0.9, 0.32]),
        makeLineBlock('p1_b6', 1, 'name1d.site/dropper.exe 完成投递', [0.1, 0.33, 0.7, 0.35]),
        makeLineBlock('p2_b1', 2, 'MD5：5d3938c5cbdfb31f0d4229e9306cbd9b', [0.1, 0.4, 0.6, 0.42]),
        makeLineBlock(
          'p2_b2',
          2,
          '以太坊钱包 0x1234567890abcdef1234567890abcdef12345678',
          [0.1, 0.45, 0.8, 0.47],
        ),
      ],
    };

    const result = engine.extract(doc);

    // Valid IOCs
    const ip45 = result.iocs.find((i) => i.type === 'ipv4' && i.value === '45.146.165.91');
    expect(ip45).toBeDefined();
    expect(ip45?.status).toBe('verified');
    expect(ip45?.port).toBe(8080);
    // Character-level bbox must be strictly narrower than the full line [0.1, 0.9]
    const ipBox = ip45?.occurrences[0]?.mergedBbox;
    expect(ipBox).toBeDefined();
    expect((ipBox?.[2] ?? 1) - (ipBox?.[0] ?? 0)).toBeLessThan(0.5);

    // Private IP kept with tag
    const privateIp = result.iocs.find((i) => i.type === 'ipv4' && i.value === '10.0.1.5');
    expect(privateIp?.tags).toContain('private_ip');

    // Cross-line stitched URL
    const stitchedUrl = result.iocs.find(
      (i) => i.type === 'url' && i.value === 'http://name1d.site/dropper.exe',
    );
    expect(stitchedUrl).toBeDefined();
    expect(stitchedUrl?.occurrences[0]?.joined).toBe(true);
    expect(stitchedUrl?.occurrences[0]?.bboxes).toHaveLength(2);

    // MD5 & Ethereum address
    expect(
      result.iocs.some((i) => i.type === 'md5' && i.value === '5d3938c5cbdfb31f0d4229e9306cbd9b'),
    ).toBe(true);
    expect(result.iocs.some((i) => i.type === 'eth_address')).toBe(true);

    // Filtered non-destructively (chapter number, filename, package name, masked IP, allowlisted github)
    expect(
      result.filtered.some((f) => f.value === '3.6.2.1' && f.tags.includes('version_string')),
    ).toBe(true);
    expect(
      result.filtered.some((f) => f.value === 'payload.py' && f.tags.includes('likely_filename')),
    ).toBe(true);
    expect(
      result.filtered.some((f) => f.value === 'com.tencent.mm' && f.tags.includes('package_name')),
    ).toBe(true);
    expect(
      result.filtered.some((f) => f.value === '192.168.1.*' && f.tags.includes('masked')),
    ).toBe(true);
    expect(
      result.filtered.some((f) => f.value === 'github.com' && f.tags.includes('allowlisted')),
    ).toBe(true);
  });
});
