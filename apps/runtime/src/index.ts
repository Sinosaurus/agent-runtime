import fs from 'node:fs/promises';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { config } from './config.js';
import { AgentExecutor } from './services/agent-executor.js';
import { AgentsStore } from './services/agents-store.js';
import { ConcurrencyManager } from './services/concurrency.js';
import { InteractionHub } from './services/interaction-hub.js';
import { SessionStore } from './services/session-store.js';
import { CapabilitiesStore } from './services/skills-store.js';
import { TraceService } from './services/trace.service.js';
import { logJson } from './utils/logger.js';

/**
 * K8s 挂载空 PVC 到 /data 时会覆盖镜像内预置文件，
 * 因此启动时自动确保目录与跳过 onboarding 的 .claude.json 存在。
 */
async function ensureDataDirs(): Promise<void> {
  await fs.mkdir(config.workspacesDir, { recursive: true });
  await fs.mkdir(config.claudeConfigDir, { recursive: true });

  const onboardingFile = path.join(config.claudeConfigDir, '.claude.json');
  try {
    await fs.access(onboardingFile);
  } catch {
    await fs.writeFile(onboardingFile, JSON.stringify({ hasCompletedOnboarding: true }), 'utf8');
    logJson('info', 'initialized claude onboarding config', { path: onboardingFile });
  }
}

async function main(): Promise<void> {
  await ensureDataDirs();

  const concurrency = new ConcurrencyManager(config.maxConcurrency);
  const sessionStore = new SessionStore(config);
  const interactionHub = new InteractionHub(config);
  const traceService = new TraceService();
  const capabilities = new CapabilitiesStore(config);
  const agentsStore = new AgentsStore(config);

  await sessionStore.connect();
  await interactionHub.connect();
  await traceService.init();
  await capabilities.init();
  await agentsStore.init();

  // 每小时扫描清理过期 workspace，防 PVC 磁盘写满
  const cleanupInterval = setInterval(() => {
    void sessionStore.cleanupExpiredWorkspaces(config.workspaceTtlHours);
  }, 3600 * 1000);
  cleanupInterval.unref();

  const executor = new AgentExecutor(
    sessionStore,
    interactionHub,
    traceService,
    concurrency,
    capabilities,
    agentsStore,
  );
  const app = createApp({
    executor,
    sessionStore,
    interactionHub,
    concurrency,
    capabilities,
    agentsStore,
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      logJson('info', 'agent-runtime-server started', {
        version: '1.1.0',
        address: `http://${info.address}:${info.port}`,
        openapi: '/agent-runtime-server/openapi.json',
        maxConcurrency: config.maxConcurrency,
        redisMode: config.redisMode,
        traceEnabled: traceService.isEnabled,
        gateway: config.anthropicBaseUrl,
        workspaceTtlHours: config.workspaceTtlHours,
      });
    },
  );

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupInterval);
    logJson('info', 'entering graceful drain mode', { signal });
    concurrency.startDraining();

    server.close();
    await concurrency.waitForDrain(config.shutdownGraceMs);

    logJson('info', 'flushing pg traces and closing stores');
    await Promise.allSettled([
      traceService.shutdown(),
      interactionHub.close(),
      sessionStore.close(),
    ]);

    logJson('info', 'shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

main().catch((err) => {
  logJson('error', 'fatal startup error', {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
