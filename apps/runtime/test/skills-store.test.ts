import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AppConfig } from '../src/config.js';
import { CapabilitiesStore, SkillConflictError } from '../src/services/skills-store.js';
import { createZipBuffer, extractZipBuffer } from '../src/services/zip-utils.js';

function makeTestConfig(tmpRoot: string): AppConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    apiKeys: [],
    maxConcurrency: 4,
    maxBodyBytes: 2 * 1024 * 1024,
    defaultTimeoutMs: 60_000,
    interactionTimeoutMs: 60_000,
    sseHeartbeatMs: 15_000,
    shutdownGraceMs: 10_000,
    workspaceTtlHours: 24,
    dataDir: tmpRoot,
    workspacesDir: path.join(tmpRoot, 'workspaces'),
    claudeConfigDir: path.join(tmpRoot, 'claude-config'),
    agentsDir: path.join(tmpRoot, 'agents'),
    anthropicBaseUrl: 'http://127.0.0.1:8081',
    anthropicAuthToken: 'test',
    bifrostMcpUrl: '',
    mcpGatewayUrl: '',
    mcpGatewayToken: '',
    strictMcpConfig: true,
    defaultModel: 'test-model',
    defaultOpusModel: 'test-model',
    defaultSonnetModel: 'test-model',
    defaultHaikuModel: 'test-model',
    defaultMaxTurns: 5,
    redisMode: 'none',
    redisUrl: '',
    redisNodes: '',
    redisUsername: '',
    redisPassword: '',
    redisTls: false,
    redisSentinelName: '',
    traceEnabled: false,
    traceDatabaseUrl: '',
    traceDatabaseSsl: false,
    defaultSystemPromptFile: path.join(tmpRoot, 'system-prompt.md'),
    mcpConfigFile: path.join(tmpRoot, 'mcp-servers.json'),
  };
}

describe('CapabilitiesStore (skills)', () => {
  let tmpRoot: string;
  let store: CapabilitiesStore;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-store-test-'));
    store = new CapabilitiesStore(makeTestConfig(tmpRoot));
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('imports a .zip package with single top-level dir, detects conflict, and overwrites cleanly', async () => {
    const zip = await createZipBuffer([
      {
        path: 'demo-skill/SKILL.md',
        data: Buffer.from('---\nname: demo-skill\ndescription: Demo\n---\n\nv1 body'),
      },
      { path: 'demo-skill/references/guide.md', data: Buffer.from('# guide') },
    ]);

    const first = await store.importSkillPackage({ filename: 'demo-skill.zip', data: zip });
    assert.equal(first.skill.name, 'demo-skill');
    assert.equal(first.importedFiles, 2);
    assert.equal(first.overwritten, false);

    await assert.rejects(
      () => store.importSkillPackage({ filename: 'demo-skill.zip', data: zip }),
      SkillConflictError,
    );

    const zipV2 = await createZipBuffer([
      {
        path: 'demo-skill/SKILL.md',
        data: Buffer.from('---\nname: demo-skill\ndescription: Demo v2\n---\n\nv2 body'),
      },
    ]);
    const second = await store.importSkillPackage({
      filename: 'demo-skill.zip',
      data: zipV2,
      overwrite: true,
    });
    assert.equal(second.overwritten, true);
    assert.match(second.skill.content, /v2 body/);
  });

  it('imports single .md file and round-trips exportSkillZip', async () => {
    const res = await store.importSkillPackage({
      filename: 'quick-note.md',
      data: Buffer.from('---\nname: quick-note\ndescription: Quick note\n---\ncontent'),
    });
    assert.equal(res.skill.name, 'quick-note');

    const exported = await store.exportSkillZip('quick-note');
    assert.ok(exported);
    assert.equal(exported.filename, 'quick-note.zip');
    const files = await extractZipBuffer(exported.buffer);
    assert.equal(files.length, 1);
    assert.equal(files[0].path, 'quick-note/SKILL.md');
  });

  it('serializes concurrent overwrite imports without corrupting the target directory', async () => {
    const makeZip = (ver: number) =>
      createZipBuffer([
        { path: 'race/SKILL.md', data: Buffer.from(`---\nname: race\n---\nver-${ver}`) },
        { path: 'race/scripts/run.sh', data: Buffer.from(`echo ${ver}`) },
      ]);

    const [z1, z2, z3] = await Promise.all([makeZip(1), makeZip(2), makeZip(3)]);
    await Promise.all([
      store.importSkillPackage({ filename: 'race.zip', data: z1, overwrite: true }),
      store.importSkillPackage({ filename: 'race.zip', data: z2, overwrite: true }),
      store.importSkillPackage({ filename: 'race.zip', data: z3, overwrite: true }),
    ]);

    const detail = await store.getSkill('race');
    assert.ok(detail);
    assert.equal(detail.files.length, 2);
  });

  it('recognizes .env as text and refuses deleting directories or SKILL.md', async () => {
    await store.upsertSkill('ops', '---\nname: ops\n---\nhello');
    await store.upsertSkillFile('ops', 'scripts/.env', 'FOO=bar');
    const envFile = await store.getSkillFile('ops', 'scripts/.env');
    assert.equal(envFile?.isText, true);
    assert.equal(envFile?.content, 'FOO=bar');

    await assert.rejects(() => store.deleteSkillFile('ops', 'SKILL.md'), /Cannot delete SKILL.md/);
    await assert.rejects(() => store.deleteSkillFile('ops', 'scripts'), /directory/i);
  });

  it('rejects reading or writing through symlinks inside a skill directory', async () => {
    await store.upsertSkill('sym-skill', '---\nname: sym-skill\n---\nhello');
    const secretFile = path.join(tmpRoot, 'secret.txt');
    await fs.writeFile(secretFile, 'top-secret', 'utf8');
    const linkPath = path.join(tmpRoot, 'claude-config', 'skills', 'sym-skill', 'escape.txt');
    await fs.symlink(secretFile, linkPath);

    await assert.rejects(() => store.getSkillFile('sym-skill', 'escape.txt'), /symbolic link/i);
    await assert.rejects(
      () => store.upsertSkillFile('sym-skill', 'escape.txt', 'overwrite'),
      /symbolic link/i,
    );
    await assert.rejects(() => store.deleteSkillFile('sym-skill', 'escape.txt'), /symbolic link/i);
  });
});
