#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = process.cwd();
const dataDir = resolve(rootDir, '.data/runtime');
const ssoSettingsFile = resolve(rootDir, '.data/sso-settings.json');
mkdirSync(dataDir, { recursive: true });

// Load optional .env.local from repo root
const envLocalPath = resolve(rootDir, '.env.local');
if (existsSync(envLocalPath)) {
  process.loadEnvFile(envLocalPath);
  console.log('[dev] 已加载 .env.local');
} else {
  console.log('[dev] 未找到 .env.local，使用默认本地联调配置（可复制 .env.example 为 .env.local 填入模型 Key）');
}

// Ensure shared workspace packages (packages/*) are built before starting control-plane
const requiredPkgDists = [
  'packages/contracts/dist/index.js',
  'packages/config/dist/index.js',
  'packages/logger/dist/index.js',
  'packages/observability/dist/index.js',
  'packages/service-clients/dist/index.js',
  'packages/platform-http/dist/index.js',
];
if (requiredPkgDists.some((p) => !existsSync(resolve(rootDir, p)))) {
  console.log('[dev] 检测到共享基础包尚未构建，正在先构建 packages/* ...');
  const buildRes = spawnSync('pnpm', ['--filter', './packages/*', 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (buildRes.status !== 0) {
    console.error('[dev] packages/* 构建失败，已中止启动');
    process.exit(buildRes.status ?? 1);
  }
}

const commonEnv = { ...process.env };
const services = [
  {
    name: 'runtime',
    color: '\x1b[36m',
    cwd: resolve(rootDir, 'apps/runtime'),
    cmd: 'pnpm',
    args: ['dev'],
    env: {
      ...commonEnv,
      PORT: commonEnv.RUNTIME_PORT || '8080',
      AGENT_DATA_DIR: commonEnv.AGENT_DATA_DIR || dataDir,
      TRACE_ENABLED:
        commonEnv.TRACE_ENABLED || (commonEnv.TRACE_DATABASE_URL || commonEnv.DATABASE_URL ? 'true' : 'false'),
    },
  },
  {
    name: 'control-plane',
    color: '\x1b[32m',
    cwd: resolve(rootDir, 'apps/control-plane'),
    cmd: 'pnpm',
    args: ['start:dev'],
    env: {
      ...commonEnv,
      PORT: commonEnv.CONTROL_PLANE_PORT || '3000',
      AGENT_CONTROL_PLANE_STANDALONE: 'true',
      LOCAL_STANDALONE: 'true',
      APOLLO_ENABLED: 'false',
      SSO_AUTH_MODE: commonEnv.SSO_AUTH_MODE || 'skip',
      SSO_SETTINGS_FILE: commonEnv.SSO_SETTINGS_FILE || ssoSettingsFile,
      AGENT_RUNTIME_URL:
        commonEnv.AGENT_RUNTIME_URL ||
        `http://127.0.0.1:${commonEnv.RUNTIME_PORT || '8080'}/agent-runtime-server`,
    },
  },
  {
    name: 'console',
    color: '\x1b[35m',
    cwd: resolve(rootDir, 'apps/console'),
    cmd: 'pnpm',
    args: ['dev'],
    env: {
      ...commonEnv,
      VITE_API_TARGET: `http://127.0.0.1:${commonEnv.CONTROL_PLANE_PORT || '3000'}`,
    },
  },
];

const reset = '\x1b[0m';
const children = [];

for (const svc of services) {
  const child = spawn(svc.cmd, svc.args, {
    cwd: svc.cwd,
    env: svc.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);

  const prefix = `${svc.color}[${svc.name}]${reset} `;
  const pipeLines = (stream, target) => {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) target.write(prefix + line + '\n');
      }
    });
  };
  pipeLines(child.stdout, process.stdout);
  pipeLines(child.stderr, process.stderr);

  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`${prefix}进程异常退出 (code=${code})`);
    }
  });
}

console.log('');
console.log('===============================================================');
console.log('  本地联调三端启动中：');
console.log('  - 前端控制台 (Console):       http://127.0.0.1:5173');
console.log('  - 控制面 BFF (Control Plane): http://127.0.0.1:3000/api/health/ready');
console.log('  - 执行内核   (Runtime):       http://127.0.0.1:8080/agent-runtime-server/healthz');
console.log('  按 Ctrl+C 一键停止全部服务');
console.log('===============================================================');
console.log('');

const shutdown = () => {
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
