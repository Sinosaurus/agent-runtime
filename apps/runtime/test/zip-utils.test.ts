import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  crc32,
  createZipBuffer,
  extractZipBuffer,
  sanitizeArchivePath,
} from '../src/services/zip-utils.js';

function patchCentralHeader(zip: Buffer, mutator: (buf: Buffer, cdOffset: number) => void): Buffer {
  const copy = Buffer.from(zip);
  const eocdOffset = copy.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const cdOffset = copy.readUInt32LE(eocdOffset + 16);
  mutator(copy, cdOffset);
  return copy;
}

describe('zip-utils', () => {
  it('round-trips standard entries via createZipBuffer / extractZipBuffer', async () => {
    const input = [
      { path: 'k8s-audit/SKILL.md', data: Buffer.from('---\nname: k8s-audit\n---\nhello', 'utf8') },
      { path: 'k8s-audit/scripts/check.sh', data: Buffer.from('#!/usr/bin/env bash\necho ok\n', 'utf8') },
    ];
    const zip = await createZipBuffer(input);
    const extracted = await extractZipBuffer(zip);
    assert.equal(extracted.length, 2);
    assert.equal(extracted[0].path, input[0].path);
    assert.deepEqual(extracted[0].data, input[0].data);
    assert.equal(extracted[1].path, input[1].path);
    assert.deepEqual(extracted[1].data, input[1].data);
  });

  it('rejects path traversal and absolute paths', () => {
    assert.throws(() => sanitizeArchivePath('../evil.sh'), /traversal/i);
    assert.throws(() => sanitizeArchivePath('a/../../evil.sh'), /traversal/i);
    assert.throws(() => sanitizeArchivePath('/etc/passwd'), /absolute/i);
    assert.throws(() => sanitizeArchivePath('C:\\windows\\system32'), /absolute/i);
    assert.throws(() => sanitizeArchivePath('a\0b.md'), /invalid/i);
  });

  it('rejects symbolic link entries', async () => {
    const zip = await createZipBuffer([{ path: 'SKILL.md', data: Buffer.from('hi') }]);
    const symlinkZip = patchCentralHeader(zip, (buf, cdOffset) => {
      // external_file_attributes: Unix symlink mode 0o120777 << 16
      buf.writeUInt32LE((0o120777 << 16) >>> 0, cdOffset + 38);
    });
    await assert.rejects(() => extractZipBuffer(symlinkZip), /symbolic link/i);
  });

  it('rejects forged uncompressedSize and zip bombs', async () => {
    const zip = await createZipBuffer([{ path: 'SKILL.md', data: Buffer.from('hello world') }]);
    const forgedZip = patchCentralHeader(zip, (buf, cdOffset) => {
      buf.writeUInt32LE(5, cdOffset + 24);
    });
    await assert.rejects(() => extractZipBuffer(forgedZip), /mismatch/i);

    const bombPayload = Buffer.alloc(100_000, 'A');
    const bombZip = await createZipBuffer([{ path: 'bomb.txt', data: bombPayload }]);
    await assert.rejects(
      () => extractZipBuffer(bombZip, { maxCompressionRatio: 10 }),
      /compression ratio/i,
    );
  });

  it('rejects ZIP64 sentinel values', async () => {
    const zip = await createZipBuffer([{ path: 'SKILL.md', data: Buffer.from('hello') }]);
    const zip64 = Buffer.from(zip);
    const eocdOffset = zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    zip64.writeUInt16LE(0xffff, eocdOffset + 10);
    await assert.rejects(() => extractZipBuffer(zip64), /ZIP64/i);
  });

  it('rejects case-conflicting and file/directory-conflicting entry paths', async () => {
    const caseZip = await createZipBuffer([
      { path: 'SKILL.md', data: Buffer.from('a') },
      { path: 'skill.md', data: Buffer.from('b') },
    ]);
    await assert.rejects(() => extractZipBuffer(caseZip), /case-conflicting|duplicate/i);

    const conflictZip = await createZipBuffer([
      { path: 'scripts', data: Buffer.from('file') },
      { path: 'scripts/run.sh', data: Buffer.from('echo hi') },
    ]);
    await assert.rejects(() => extractZipBuffer(conflictZip), /conflicts/i);
  });

  it('computes deterministic CRC32', () => {
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  });
});
