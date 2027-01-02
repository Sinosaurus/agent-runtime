import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const inflateRawAsync = promisify(zlib.inflateRaw);
const deflateRawAsync = promisify(zlib.deflateRaw);

export interface ZipEntry {
  /** Normalized POSIX relative path inside archive (no leading slash, no `..`) */
  path: string;
  data: Buffer;
}

export interface ExtractZipLimits {
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxCompressionRatio?: number;
}

const DEFAULT_LIMITS: Required<ExtractZipLimits> = {
  maxEntries: 200,
  maxFileBytes: 10 * 1024 * 1024, // 10MB per file
  maxTotalBytes: 30 * 1024 * 1024, // 30MB total uncompressed
  maxCompressionRatio: 100, // zip bomb protection
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 校验并规范化归档内相对路径，彻底阻断路径穿越、绝对路径、空字节与反斜杠攻击。
 */
export function sanitizeArchivePath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0')) {
    throw new Error(`Invalid archive entry path: ${rawPath}`);
  }
  const normalizedSlash = rawPath.replace(/\\/g, '/');
  if (normalizedSlash.startsWith('/') || /^[a-zA-Z]:/.test(normalizedSlash)) {
    throw new Error(`Absolute path is not allowed in archive: ${rawPath}`);
  }
  const posix = path.posix.normalize(normalizedSlash).replace(/^\.\//, '');
  if (!posix || posix === '.' || posix === '..' || posix.startsWith('../') || posix.includes('/../')) {
    throw new Error(`Path traversal detected in archive: ${rawPath}`);
  }
  return posix;
}

function shouldSkipMetadataPath(p: string): boolean {
  const parts = p.split('/');
  if (parts[0] === '__MACOSX') return true;
  const base = parts[parts.length - 1];
  if (base === '.DS_Store' || base === 'Thumbs.db') return true;
  return false;
}

function findEndOfCentralDirectory(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

interface ParsedZipMeta {
  safePath: string;
  method: number;
  expectedCrc: number;
  compressedSize: number;
  uncompressedSize: number;
  dataStart: number;
  dataEnd: number;
}

function assertNoPathConflicts(entries: ParsedZipMeta[]): void {
  const seenLowerFiles = new Set<string>();
  const dirPrefixes = new Set<string>();

  for (const entry of entries) {
    const lower = entry.safePath.toLowerCase();
    if (seenLowerFiles.has(lower)) {
      throw new Error(`Duplicate or case-conflicting entry path in zip archive: ${entry.safePath}`);
    }
    if (dirPrefixes.has(lower)) {
      throw new Error(`Entry path conflicts with a directory in zip archive: ${entry.safePath}`);
    }

    const parts = lower.split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (seenLowerFiles.has(prefix)) {
        throw new Error(`Directory path conflicts with an existing file in zip archive: ${entry.safePath}`);
      }
      dirPrefixes.add(prefix);
    }
    seenLowerFiles.add(lower);
  }
}

/**
 * 零依赖纯 Node.js 异步 ZIP 解压器（支持 STORE=0 与 DEFLATE=8）：
 * 内置防路径穿越、防软链、防 ZIP64 哨兵、防伪造头部 Zip Bomb、防大小写/目录冲突及 CRC32 校验。
 */
export async function extractZipBuffer(
  zipBuffer: Buffer,
  limits?: ExtractZipLimits,
): Promise<ZipEntry[]> {
  const cfg = { ...DEFAULT_LIMITS, ...limits };
  if (zipBuffer.length < 22) {
    throw new Error('Invalid zip archive: file is too small');
  }

  const eocdOffset = findEndOfCentralDirectory(zipBuffer);
  if (eocdOffset === -1) {
    throw new Error('Invalid zip archive: End of Central Directory not found');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported');
  }
  if (totalEntries > cfg.maxEntries) {
    throw new Error(`Zip archive contains too many entries (${totalEntries} > ${cfg.maxEntries})`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid zip archive: Central Directory out of bounds');
  }

  const parsedEntries: ParsedZipMeta[] = [];
  let offset = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > eocdOffset) {
      throw new Error('Invalid zip archive: truncated Central Directory header');
    }
    const sig = zipBuffer.readUInt32LE(offset);
    if (sig !== 0x02014b50) {
      throw new Error('Invalid zip archive: bad Central Directory signature');
    }

    const flags = zipBuffer.readUInt16LE(offset + 8);
    const method = zipBuffer.readUInt16LE(offset + 10);
    const expectedCrc = zipBuffer.readUInt32LE(offset + 16);
    const compressedSize = zipBuffer.readUInt32LE(offset + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(offset + 24);
    const nameLen = zipBuffer.readUInt16LE(offset + 28);
    const extraLen = zipBuffer.readUInt16LE(offset + 30);
    const commentLen = zipBuffer.readUInt16LE(offset + 32);
    const externalAttr = zipBuffer.readUInt32LE(offset + 38);
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42);

    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > eocdOffset) {
      throw new Error('Invalid zip archive: truncated entry filename');
    }
    const rawName = zipBuffer.subarray(nameStart, nameEnd).toString('utf8');
    offset = nameEnd + extraLen + commentLen;

    // 忽略目录条目
    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue;

    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error(`ZIP64 entry is not supported: ${rawName}`);
    }

    // 拒绝加密条目
    if ((flags & 0x01) !== 0) {
      throw new Error(`Encrypted zip entry is not supported: ${rawName}`);
    }

    // 拒绝 Unix 符号链接 (0o120000)
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symbolic link entry is not allowed in zip archive: ${rawName}`);
    }

    const safePath = sanitizeArchivePath(rawName);
    if (shouldSkipMetadataPath(safePath)) continue;

    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported zip compression method (${method}) for entry: ${safePath}`);
    }
    if (method === 0 && compressedSize !== uncompressedSize) {
      throw new Error(`Invalid STORE entry size mismatch: ${safePath}`);
    }
    if (uncompressedSize > cfg.maxFileBytes) {
      throw new Error(`Entry exceeds single file size limit (${cfg.maxFileBytes} bytes): ${safePath}`);
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > cfg.maxCompressionRatio) {
      throw new Error(`Suspicious compression ratio detected (possible zip bomb): ${safePath}`);
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`Invalid local header offset for entry: ${safePath}`);
    }
    if (zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Bad local file header signature for entry: ${safePath}`);
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new Error(`Truncated data payload for entry: ${safePath}`);
    }

    parsedEntries.push({
      safePath,
      method,
      expectedCrc,
      compressedSize,
      uncompressedSize,
      dataStart,
      dataEnd,
    });
  }

  assertNoPathConflicts(parsedEntries);

  const entries: ZipEntry[] = await Promise.all(
    parsedEntries.map(async (meta) => {
      const compressedData = zipBuffer.subarray(meta.dataStart, meta.dataEnd);
      const data: Buffer =
        meta.method === 0
          ? Buffer.from(compressedData)
          : Buffer.from(
              await inflateRawAsync(compressedData, { maxOutputLength: cfg.maxFileBytes }),
            );

      if (data.length > cfg.maxFileBytes) {
        throw new Error(`Decompressed entry exceeds file size limit: ${meta.safePath}`);
      }
      if (data.length !== meta.uncompressedSize) {
        throw new Error(
          `Decompressed size mismatch for entry "${meta.safePath}" (${data.length} !== ${meta.uncompressedSize})`,
        );
      }
      if (meta.compressedSize > 0 && data.length / meta.compressedSize > cfg.maxCompressionRatio) {
        throw new Error(
          `Suspicious actual compression ratio detected (possible zip bomb): ${meta.safePath}`,
        );
      }

      const actualCrc = crc32(data);
      if (actualCrc !== meta.expectedCrc) {
        throw new Error(`CRC32 checksum mismatch for entry: ${meta.safePath}`);
      }

      return { path: meta.safePath, data };
    }),
  );

  let totalUncompressed = 0;
  for (const entry of entries) {
    totalUncompressed += entry.data.length;
    if (totalUncompressed > cfg.maxTotalBytes) {
      throw new Error(`Archive exceeds total uncompressed size limit (${cfg.maxTotalBytes} bytes)`);
    }
  }

  return entries;
}

/**
 * 零依赖纯 Node.js 异步 ZIP 打包器（DEFLATE=8 + UTF-8 文件名）。
 */
export async function createZipBuffer(entries: ZipEntry[]): Promise<Buffer> {
  if (entries.length > 0xffff) {
    throw new Error(`Too many entries for standard ZIP archive (${entries.length} > 65535)`);
  }

  const prepared = await Promise.all(
    entries.map(async (entry) => {
      const safePath = sanitizeArchivePath(entry.path);
      const nameBuf = Buffer.from(safePath, 'utf8');
      const uncompressed = entry.data;
      const compressed = Buffer.from(await deflateRawAsync(uncompressed));
      const useStore = compressed.length >= uncompressed.length;
      const method = useStore ? 0 : 8;
      const payload = useStore ? uncompressed : compressed;
      const checksum = crc32(uncompressed);
      return { nameBuf, uncompressed, method, payload, checksum };
    }),
  );

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const item of prepared) {
    const { nameBuf, uncompressed, method, payload, checksum } = item;

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date (2022-01-01)
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attr
    centralHeader.writeUInt32LE(0, 38); // external attr
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}
