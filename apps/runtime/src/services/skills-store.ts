import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { logJson } from '../utils/logger.js';
import {
  createZipBuffer,
  extractZipBuffer,
  sanitizeArchivePath,
  type ZipEntry,
} from './zip-utils.js';

export interface SkillFileEntry {
  path: string;
  sizeBytes: number;
  isText: boolean;
}

export interface SkillSummary {
  name: string;
  description?: string;
  updatedAt: string;
  sizeBytes: number;
  fileCount: number;
}

export interface SkillDetail extends SkillSummary {
  content: string;
  files: SkillFileEntry[];
}

export interface SkillFileDetail extends SkillFileEntry {
  content: string;
}

export class SkillConflictError extends Error {
  constructor(
    public readonly skillName: string,
    message = `Skill "${skillName}" already exists`,
  ) {
    super(message);
    this.name = 'SkillConflictError';
  }
}

const VALID_SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const MAX_SINGLE_TEXT_FILE_BYTES = 2 * 1024 * 1024; // 2MB inline text editing limit
const MAX_EXPORT_TOTAL_BYTES = 30 * 1024 * 1024; // 30MB export archive limit
const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.sh',
  '.bash',
  '.zsh',
  '.py',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.jsx',
  '.vue',
  '.css',
  '.scss',
  '.html',
  '.xml',
  '.svg',
  '.csv',
  '.sql',
  '.graphql',
  '.prisma',
]);

function isTextFilename(filePath: string): boolean {
  const base = path.posix.basename(filePath).toLowerCase();
  if (
    base === 'dockerfile' ||
    base === 'makefile' ||
    base === 'license' ||
    base === 'readme' ||
    base === '.env' ||
    base.startsWith('.env.') ||
    base === '.gitignore'
  ) {
    return true;
  }
  const ext = path.posix.extname(base);
  return TEXT_EXTENSIONS.has(ext);
}

function parseFrontmatterField(markdown: string, field: string): string | undefined {
  const match = markdown.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return undefined;
  const regex = new RegExp(`^\\s*${field}\\s*:`);
  const line = match[1].split(/\r?\n/).find((l) => regex.test(l));
  if (!line) return undefined;
  const value = line
    .replace(regex, '')
    .trim()
    .replace(/^['"]|['"]$/g, '');
  return value || undefined;
}

function normalizeCandidateSkillName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .slice(0, 64);
}

/**
 * 如果所有条目都位于同一个顶层目录下（例如 zip 了整个 `my-skill/` 文件夹），则剥离该顶层前缀。
 */
function stripSingleTopLevelDir(entries: ZipEntry[]): {
  entries: ZipEntry[];
  topLevelDir?: string;
} {
  if (entries.length === 0) return { entries };
  const firstParts = entries.map((e) => e.path.split('/'));
  if (firstParts.some((parts) => parts.length < 2)) {
    return { entries };
  }
  const candidate = firstParts[0][0];
  if (!firstParts.every((parts) => parts[0] === candidate)) {
    return { entries };
  }
  return {
    topLevelDir: candidate,
    entries: entries.map((e) => ({
      path: e.path.slice(candidate.length + 1),
      data: e.data,
    })),
  };
}

/**
 * 企业级 Skills / SystemPrompt / MCP 热管理存储：
 * - Skills 持久化在 PVC 目录 (${CLAUDE_CONFIG_DIR}/skills/<name>/...)，支持多文件包（SKILL.md + scripts/ + references/ + assets/）；
 * - 支持 .zip 目录包与单文件 SKILL.md 导入导出，内置路径穿越/Zip Bomb 防护与原子替换；
 * - API 写入后立刻生效，无需重启 Pod 或重打镜像；
 * - System Prompt 支持通过 API 在线覆盖（持久化在 ${CLAUDE_CONFIG_DIR}/system-prompt.md），未覆盖时回退 ConfigMap；
 * - MCP Servers 按文件 mtime 自动热重载，并支持自动挂载 MCP Gateway 聚合端点。
 */
export class CapabilitiesStore {
  private readonly skillsDir: string;
  private readonly overrideSystemPromptPath: string;
  private readonly skillLocks = new Map<string, Promise<void>>();
  private mcpCache: { mtimeMs: number; servers: Record<string, unknown> } | null = null;

  constructor(private readonly cfg: AppConfig) {
    this.skillsDir = path.join(cfg.claudeConfigDir, 'skills');
    this.overrideSystemPromptPath = path.join(cfg.claudeConfigDir, 'system-prompt.md');
  }

  private async withSkillLock<T>(skillName: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.skillLocks.get(skillName) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => gate);
    this.skillLocks.set(skillName, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.skillLocks.get(skillName) === chained) {
        this.skillLocks.delete(skillName);
      }
    }
  }

  private async assertNoSymlink(skillRoot: string, safeRelPath: string): Promise<void> {
    const segments = safeRelPath.split('/').filter(Boolean);
    const rootCheck = await fs.lstat(skillRoot).catch(() => null);
    if (rootCheck?.isSymbolicLink()) {
      throw new Error(`Symbolic link skill directory is not allowed: ${skillRoot}`);
    }
    const checks = await Promise.all(
      segments.map(async (_, idx) => {
        const currentPath = path.join(skillRoot, ...segments.slice(0, idx + 1));
        const stat = await fs.lstat(currentPath).catch((err: NodeJS.ErrnoException) => {
          if (err?.code === 'ENOENT') return null;
          throw err;
        });
        return { currentPath, stat };
      }),
    );
    for (const { stat } of checks) {
      if (stat?.isSymbolicLink()) {
        throw new Error(`Symbolic link is not allowed inside skill directory: ${safeRelPath}`);
      }
    }
  }

  async init(): Promise<void> {
    await fs.mkdir(this.skillsDir, { recursive: true });
  }

  validateSkillName(name: string): void {
    if (!VALID_SKILL_NAME.test(name)) {
      throw new Error(
        'Invalid skill name: must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$',
      );
    }
  }

  private resolveSafeSkillFilePath(skillName: string, relPath: string): {
    safeRelPath: string;
    absPath: string;
  } {
    this.validateSkillName(skillName);
    const safeRelPath = sanitizeArchivePath(relPath);
    const skillRoot = path.resolve(this.skillsDir, skillName);
    const absPath = path.resolve(skillRoot, safeRelPath);
    if (absPath !== skillRoot && !absPath.startsWith(skillRoot + path.sep)) {
      throw new Error(`Resolved path escapes skill directory: ${relPath}`);
    }
    return { safeRelPath, absPath };
  }

  private async collectDirFiles(
    rootDir: string,
    currentDir = rootDir,
  ): Promise<SkillFileEntry[]> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    const nested = await Promise.all(
      entries.map(async (entry): Promise<SkillFileEntry[]> => {
        if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') return [];
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isSymbolicLink()) return [];
        if (entry.isDirectory()) {
          return this.collectDirFiles(rootDir, fullPath);
        }
        if (entry.isFile()) {
          const stat = await fs.stat(fullPath);
          const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');
          return [
            {
              path: relPath,
              sizeBytes: stat.size,
              isText: isTextFilename(relPath),
            },
          ];
        }
        return [];
      }),
    );
    return nested.flat().toSorted((a, b) => {
      if (a.path === 'SKILL.md') return -1;
      if (b.path === 'SKILL.md') return 1;
      return a.path.localeCompare(b.path);
    });
  }

  async listSkills(): Promise<SkillSummary[]> {
    await fs.mkdir(this.skillsDir, { recursive: true });
    const entries = await fs.readdir(this.skillsDir, { withFileTypes: true });
    const items = await Promise.all(
      entries.map(async (entry): Promise<SkillSummary | null> => {
        if (!entry.isDirectory() || entry.name.startsWith('.tmp-')) return null;
        const dir = path.join(this.skillsDir, entry.name);
        const skillFile = path.join(dir, 'SKILL.md');
        try {
          const [stat, content, files] = await Promise.all([
            fs.stat(skillFile),
            fs.readFile(skillFile, 'utf8'),
            this.collectDirFiles(dir),
          ]);
          const totalSize = files.reduce((sum, f) => sum + f.sizeBytes, 0);
          return {
            name: entry.name,
            description: parseFrontmatterField(content, 'description'),
            updatedAt: stat.mtime.toISOString(),
            sizeBytes: totalSize,
            fileCount: files.length,
          };
        } catch {
          return null;
        }
      }),
    );

    return items
      .filter((item): item is SkillSummary => item !== null)
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  async getSkill(name: string): Promise<SkillDetail | null> {
    this.validateSkillName(name);
    const dir = path.join(this.skillsDir, name);
    const skillFile = path.join(dir, 'SKILL.md');
    try {
      const [stat, content, files] = await Promise.all([
        fs.stat(skillFile),
        fs.readFile(skillFile, 'utf8'),
        this.collectDirFiles(dir),
      ]);
      const totalSize = files.reduce((sum, f) => sum + f.sizeBytes, 0);
      return {
        name,
        description: parseFrontmatterField(content, 'description'),
        updatedAt: stat.mtime.toISOString(),
        sizeBytes: totalSize,
        fileCount: files.length,
        content,
        files,
      };
    } catch {
      return null;
    }
  }

  async upsertSkill(name: string, content: string): Promise<SkillDetail> {
    this.validateSkillName(name);
    return this.withSkillLock(name, async () => {
      const dir = path.join(this.skillsDir, name);
      const skillFile = path.join(dir, 'SKILL.md');
      await fs.mkdir(dir, { recursive: true });
      await this.assertNoSymlink(dir, 'SKILL.md');
      await fs.writeFile(skillFile, content, 'utf8');
      const detail = await this.getSkill(name);
      if (!detail) {
        throw new Error(`Failed to read back skill "${name}" after write`);
      }
      logJson('info', 'skill upserted', { skill: name, sizeBytes: detail.sizeBytes });
      return detail;
    });
  }

  async getSkillFile(name: string, relPath: string): Promise<SkillFileDetail | null> {
    const { safeRelPath, absPath } = this.resolveSafeSkillFilePath(name, relPath);
    const skillRoot = path.resolve(this.skillsDir, name);
    await this.assertNoSymlink(skillRoot, safeRelPath);
    try {
      const stat = await fs.lstat(absPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic link is not allowed inside skill directory: ${safeRelPath}`);
      }
      if (!stat.isFile()) return null;
      const isText = isTextFilename(safeRelPath);
      if (!isText) {
        return {
          path: safeRelPath,
          sizeBytes: stat.size,
          isText: false,
          content: '',
        };
      }
      if (stat.size > MAX_SINGLE_TEXT_FILE_BYTES) {
        throw new Error(`File too large to edit inline (${stat.size} bytes > ${MAX_SINGLE_TEXT_FILE_BYTES})`);
      }
      const content = await fs.readFile(absPath, 'utf8');
      return {
        path: safeRelPath,
        sizeBytes: stat.size,
        isText: true,
        content,
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
  }

  async upsertSkillFile(name: string, relPath: string, content: string): Promise<SkillFileDetail> {
    const { safeRelPath, absPath } = this.resolveSafeSkillFilePath(name, relPath);
    if (!isTextFilename(safeRelPath)) {
      throw new Error(`Binary or unsupported file type for inline editing: ${safeRelPath}`);
    }
    const byteLen = Buffer.byteLength(content, 'utf8');
    if (byteLen > MAX_SINGLE_TEXT_FILE_BYTES) {
      throw new Error(`File content exceeds inline edit limit (${MAX_SINGLE_TEXT_FILE_BYTES} bytes)`);
    }
    return this.withSkillLock(name, async () => {
      const skillRoot = path.resolve(this.skillsDir, name);
      await fs.access(path.join(skillRoot, 'SKILL.md'));
      await this.assertNoSymlink(skillRoot, safeRelPath);
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      await fs.writeFile(absPath, content, 'utf8');
      const stat = await fs.stat(absPath);
      logJson('info', 'skill file upserted', { skill: name, file: safeRelPath, sizeBytes: stat.size });
      return {
        path: safeRelPath,
        sizeBytes: stat.size,
        isText: true,
        content,
      };
    });
  }

  async deleteSkillFile(name: string, relPath: string): Promise<boolean> {
    const { safeRelPath, absPath } = this.resolveSafeSkillFilePath(name, relPath);
    if (safeRelPath === 'SKILL.md') {
      throw new Error('Cannot delete SKILL.md directly; delete the entire skill instead');
    }
    return this.withSkillLock(name, async () => {
      const skillRoot = path.resolve(this.skillsDir, name);
      await this.assertNoSymlink(skillRoot, safeRelPath);
      let stat;
      try {
        stat = await fs.lstat(absPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
        throw err;
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic link is not allowed inside skill directory: ${safeRelPath}`);
      }
      if (stat.isDirectory()) {
        throw new Error('Cannot delete a directory; specify a file path');
      }
      await fs.rm(absPath, { force: true });
      logJson('info', 'skill file deleted', { skill: name, file: safeRelPath });
      return true;
    });
  }

  /**
   * 导入 Skill 包（支持 .zip 目录包或单文件 .md）。
   * - 自动剥离单层顶层目录；
   * - 校验 SKILL.md 存在；
   * - 若同名 Skill 已存在且 overwrite !== true，抛出 SkillConflictError 供前端确认；
   * - 使用进程内互斥锁 + 临时目录暂存并原子替换，避免并发竞态与导入中途失败损坏原有技能。
   */
  async importSkillPackage(params: {
    filename: string;
    data: Buffer;
    nameOverride?: string;
    overwrite?: boolean;
  }): Promise<{ skill: SkillDetail; importedFiles: number; overwritten: boolean }> {
    const ext = path.extname(params.filename || '').toLowerCase();
    let entries: ZipEntry[];
    let folderHint: string | undefined;

    if (ext === '.zip') {
      const rawEntries = await extractZipBuffer(params.data);
      const stripped = stripSingleTopLevelDir(rawEntries);
      entries = stripped.entries;
      folderHint = stripped.topLevelDir;
    } else if (ext === '.md' || ext === '.markdown') {
      entries = [{ path: 'SKILL.md', data: params.data }];
    } else {
      throw new Error('Unsupported file format: only .zip and .md files are allowed');
    }

    const skillMdEntry = entries.find((e) => e.path === 'SKILL.md');
    if (!skillMdEntry) {
      throw new Error('Invalid skill package: SKILL.md not found at package root');
    }

    const skillMdContent = skillMdEntry.data.toString('utf8');
    if (!skillMdContent.trim()) {
      throw new Error('Invalid skill package: SKILL.md is empty');
    }

    const frontmatterName = parseFrontmatterField(skillMdContent, 'name');
    const filenameBase = path.basename(params.filename || '', ext);
    const rawCandidate =
      params.nameOverride?.trim() ||
      frontmatterName ||
      folderHint ||
      (filenameBase.toLowerCase() === 'skill' ? '' : filenameBase);

    const resolvedName = params.nameOverride?.trim()
      ? params.nameOverride.trim()
      : normalizeCandidateSkillName(rawCandidate || '');

    if (!resolvedName) {
      throw new Error(
        'Cannot determine skill name: please specify a name or add "name:" in SKILL.md frontmatter',
      );
    }
    this.validateSkillName(resolvedName);

    return this.withSkillLock(resolvedName, async () => {
      const targetDir = path.join(this.skillsDir, resolvedName);
      let alreadyExists = false;
      try {
        await fs.access(targetDir);
        alreadyExists = true;
      } catch {
        alreadyExists = false;
      }

      if (alreadyExists && !params.overwrite) {
        throw new SkillConflictError(resolvedName);
      }

      // 使用临时目录暂存并原子替换，避免损坏已有目录
      await fs.mkdir(this.skillsDir, { recursive: true });
      const stageDir = path.join(this.skillsDir, `.tmp-${randomUUID()}`);
      const backupDir = path.join(this.skillsDir, `.tmp-bak-${randomUUID()}`);
      try {
        await fs.mkdir(stageDir, { recursive: true });
        const targets = entries.map((entry) => {
          const safeRel = sanitizeArchivePath(entry.path);
          const dest = path.resolve(stageDir, safeRel);
          if (!dest.startsWith(stageDir + path.sep)) {
            throw new Error(`Invalid destination path in package: ${entry.path}`);
          }
          return { dest, data: entry.data };
        });
        const uniqueDirs = Array.from(new Set(targets.map((t) => path.dirname(t.dest))));
        await Promise.all(uniqueDirs.map((d) => fs.mkdir(d, { recursive: true })));
        await Promise.all(targets.map((t) => fs.writeFile(t.dest, t.data)));

        if (alreadyExists) {
          await fs.rename(targetDir, backupDir);
        }
        try {
          await fs.rename(stageDir, targetDir);
        } catch (swapErr) {
          if (alreadyExists) {
            await fs.rename(backupDir, targetDir).catch(() => {});
          }
          throw swapErr;
        }
        if (alreadyExists) {
          await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
        }
      } catch (err) {
        await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
        throw err;
      }

      const detail = await this.getSkill(resolvedName);
      if (!detail) {
        throw new Error(`Failed to load imported skill "${resolvedName}"`);
      }

      logJson('info', 'skill package imported', {
        skill: resolvedName,
        fileCount: entries.length,
        sizeBytes: detail.sizeBytes,
        overwritten: alreadyExists,
      });

      return {
        skill: detail,
        importedFiles: entries.length,
        overwritten: alreadyExists,
      };
    });
  }

  /**
   * 导出指定 Skill 整个目录为标准 .zip（顶层保留 `<name>/` 目录，方便跨环境直接再导入）。
   */
  async exportSkillZip(name: string): Promise<{ filename: string; buffer: Buffer } | null> {
    this.validateSkillName(name);
    const dir = path.resolve(this.skillsDir, name);
    try {
      await fs.access(path.join(dir, 'SKILL.md'));
    } catch {
      return null;
    }

    const files = await this.collectDirFiles(dir);
    const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    if (totalBytes > MAX_EXPORT_TOTAL_BYTES) {
      throw new Error(
        `Skill package too large to export (${totalBytes} bytes > ${MAX_EXPORT_TOTAL_BYTES} bytes)`,
      );
    }

    const entries: ZipEntry[] = await Promise.all(
      files.map(async (file) => {
        await this.assertNoSymlink(dir, file.path);
        const absPath = path.join(dir, file.path);
        const data = await fs.readFile(absPath);
        return {
          path: `${name}/${file.path}`,
          data,
        };
      }),
    );

    return {
      filename: `${name}.zip`,
      buffer: await createZipBuffer(entries),
    };
  }

  async deleteSkill(name: string): Promise<boolean> {
    this.validateSkillName(name);
    return this.withSkillLock(name, async () => {
      const dir = path.join(this.skillsDir, name);
      try {
        await fs.access(dir);
        await fs.rm(dir, { recursive: true, force: true });
        logJson('info', 'skill deleted', { skill: name });
        return true;
      } catch {
        return false;
      }
    });
  }

  async getSystemPrompt(): Promise<{ content: string; source: 'pvc-override' | 'configmap' | 'none' }> {
    try {
      const override = (await fs.readFile(this.overrideSystemPromptPath, 'utf8')).trim();
      if (override) return { content: override, source: 'pvc-override' };
    } catch {
      // fall through
    }
    try {
      const cm = (await fs.readFile(this.cfg.defaultSystemPromptFile, 'utf8')).trim();
      if (cm) return { content: cm, source: 'configmap' };
    } catch {
      // fall through
    }
    return { content: '', source: 'none' };
  }

  async setSystemPrompt(content: string): Promise<void> {
    await fs.mkdir(this.cfg.claudeConfigDir, { recursive: true });
    await fs.writeFile(this.overrideSystemPromptPath, content, 'utf8');
    logJson('info', 'default system prompt updated via API', { length: content.length });
  }

  /**
   * 按 mtime 热加载 ConfigMap 挂载的 mcp-servers.json，并合并 Bifrost MCP Gateway 端点（若已配置）
   */
  async getMcpServers(): Promise<Record<string, unknown>> {
    let fileServers: Record<string, unknown> = {};
    try {
      const stat = await fs.stat(this.cfg.mcpConfigFile);
      if (this.mcpCache && this.mcpCache.mtimeMs === stat.mtimeMs) {
        fileServers = this.mcpCache.servers;
      } else {
        const raw = await fs.readFile(this.cfg.mcpConfigFile, 'utf8');
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        fileServers = parsed && typeof parsed === 'object' ? parsed : {};
        this.mcpCache = { mtimeMs: stat.mtimeMs, servers: fileServers };
        logJson('info', 'reloaded mcp-servers.json', { count: Object.keys(fileServers).length });
      }
    } catch {
      fileServers = {};
    }

    const merged: Record<string, unknown> = { ...fileServers };

    // 1. 优先注册独立 MCP 管理网关（如 MCPHub）
    if (this.cfg.mcpGatewayUrl && !merged['mcp-hub']) {
      merged['mcp-hub'] = {
        type: 'http',
        url: this.cfg.mcpGatewayUrl,
        ...(this.cfg.mcpGatewayToken
          ? { headers: { Authorization: `Bearer ${this.cfg.mcpGatewayToken}` } }
          : {}),
      };
    }

    // 2. 兼容历史 Bifrost MCP Gateway 配置
    if (this.cfg.bifrostMcpUrl && !merged['bifrost-llm-gateway']) {
      merged['bifrost-llm-gateway'] = {
        type: 'http',
        url: this.cfg.bifrostMcpUrl,
        ...(this.cfg.anthropicAuthToken
          ? { headers: { Authorization: `Bearer ${this.cfg.anthropicAuthToken}` } }
          : {}),
      };
    }

    return merged;
  }
}
