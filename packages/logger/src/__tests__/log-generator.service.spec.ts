import { mkdtemp, readdir, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatLogBatch, formatLogEntry } from '../generator/log-formatter';
import { LogGeneratorModule } from '../generator/log-generator.module';
import { LogGeneratorService } from '../generator/log-generator.service';

describe('LogGeneratorService', () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'nova-log-gen-'));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it('filters health check endpoints by default and respects custom ignore rules', async () => {
    const generator = new LogGeneratorService({
      service: 'nova-business-service',
      outputDir: workDir,
      customIgnorePaths: [/^\/internal\/debug/],
    });

    const healthPaths = [
      '/health',
      '/api/health',
      '/api/health/live',
      '/api/health/ready?full=true',
      '/healthz',
      '/readyz',
      '/livez',
      '/ping',
      '/metrics',
      '/actuator/health',
      '/internal/debug/pprof',
    ];

    const results = await generator.emitBatch(
      healthPaths.map((httpPath) => ({
        category: 'http',
        event: 'http.request',
        message: `GET ${httpPath}`,
        httpMethod: 'GET',
        httpPath,
      })),
    );

    expect(results).toHaveLength(0);
    expect(await readdir(workDir)).toHaveLength(0);

    const emitted = await generator.emit({
      category: 'http',
      event: 'http.request',
      message: 'POST /api/agent/parse',
      httpMethod: 'POST',
      httpPath: '/api/agent/parse',
      statusCode: 200,
    });
    expect(emitted).not.toBeNull();
    expect(emitted?.httpPath).toBe('/api/agent/parse');
  });

  it('captures full stack traces and nested causes when emitting errors', async () => {
    const generator = new LogGeneratorService({
      service: 'nova-business-service',
      outputDir: workDir,
      fileFormat: 'log',
    });

    const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const err = Object.assign(new Error('OCR service timeout', { cause }), { statusCode: 504 });

    const entry = await generator.emit({
      category: 'agent',
      event: 'agent.ocr.failed',
      message: 'Failed to invoke OCR',
      requestId: 'req-99',
      httpMethod: 'POST',
      httpPath: '/api/agent/parse',
      error: err,
    });

    expect(entry).not.toBeNull();
    expect(entry?.level).toBe('error');
    expect(entry?.error?.stack).toContain('OCR service timeout');
    expect(entry?.error?.cause?.message).toBe('socket hang up');
    expect(entry?.error?.cause?.stack).toContain('socket hang up');

    const files = await readdir(workDir);
    expect(files).toHaveLength(1);
    const content = await readFile(join(workDir, files[0]!), 'utf8');
    expect(content).toContain('[ERROR] [agent] [nova-business-service] agent.ocr.failed');
    expect(content).toContain('OCR service timeout');
    expect(content).toContain('Caused by:');
    expect(content).toContain('socket hang up');
  });

  it('rotates files when maxFileSizeBytes is exceeded and cleans up expired files', async () => {
    const generator = new LogGeneratorService({
      service: 'nova-business-service',
      outputDir: workDir,
      filePrefix: 'audit',
      fileFormat: 'jsonl',
      maxFileSizeBytes: 220,
      maxRetentionDays: 7,
    });

    const fixedDate = new Date('2026-12-01T08:00:00.000Z');
    await generator.emit({
      event: 'audit.1',
      message: 'x'.repeat(120),
      timestamp: fixedDate,
    });
    await generator.emit({
      event: 'audit.2',
      message: 'y'.repeat(120),
      timestamp: fixedDate,
    });

    const files = (await readdir(workDir)).toSorted();
    expect(files).toEqual(['audit-2026-12-01.1.jsonl', 'audit-2026-12-01.jsonl']);

    const oldTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    await utimes(join(workDir, 'audit-2026-12-01.jsonl'), oldTime, oldTime);

    const removed = await generator.cleanupExpiredFiles();
    expect(removed).toEqual(['audit-2026-12-01.jsonl']);
    expect(await readdir(workDir)).toEqual(['audit-2026-12-01.1.jsonl']);
  });

  it('serializes concurrent emits so size rotation does not race', async () => {
    const generator = new LogGeneratorService({
      service: 'nova-business-service',
      outputDir: workDir,
      filePrefix: 'concurrent',
      fileFormat: 'jsonl',
      maxFileSizeBytes: 240,
    });

    const fixedDate = new Date('2026-12-01T08:00:00.000Z');
    await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        generator.emit({
          event: `concurrent.${index}`,
          message: 'z'.repeat(120),
          timestamp: fixedDate,
        }),
      ),
    );

    const files = (await readdir(workDir)).toSorted();
    expect(files.length).toBeGreaterThanOrEqual(4);
    const contents = await Promise.all(files.map((f) => readFile(join(workDir, f), 'utf8')));
    const totalLines = contents.flatMap((c) => c.trim().split('\n'));
    expect(totalLines).toHaveLength(4);
  });

  it('exports generated entries to jsonl, log, and csv formats', async () => {
    const generator = new LogGeneratorService({ service: 'nova-business-service' });
    const entries = await generator.emitBatch([
      {
        category: 'business',
        event: 'order.created',
        message: 'Created order, id="ord-1"',
        actorId: 'user-1',
        metadata: { amount: 99 },
      },
      {
        category: 'system',
        event: 'db.error',
        message: 'Query failed',
        error: new Error('deadlock detected'),
      },
    ]);

    const csvPath = join(workDir, 'exports', 'report.csv');
    await generator.exportToFile(entries, csvPath, 'csv');
    const csv = await readFile(csvPath, 'utf8');
    expect(csv).toContain('id,timestamp,level,category');
    expect(csv).toContain('"Created order, id=""ord-1"""');
    expect(csv).toContain('deadlock detected');

    const jsonl = formatLogBatch(entries, 'jsonl');
    expect(jsonl.trim().split('\n')).toHaveLength(2);
    expect(formatLogEntry(entries[1]!, 'log')).toContain('deadlock detected');
  });

  it('supports NestJS dynamic module registration (forRoot & forRootAsync)', () => {
    const syncModule = LogGeneratorModule.forRoot({ service: 'nova-business-service' });
    expect(syncModule.exports).toContain(LogGeneratorService);

    const asyncModule = LogGeneratorModule.forRootAsync({
      useFactory: () => ({ service: 'nova-business-service' }),
    });
    expect(asyncModule.exports).toContain(LogGeneratorService);
  });
});
