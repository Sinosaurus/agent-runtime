#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const composeFile = resolve(process.cwd(), 'deploy/dev/docker-compose.deps.yml');
const userArgs = process.argv.slice(2);

function resolveComposeCommand() {
  const v2Plugin = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' });
  if (v2Plugin.status === 0) {
    return { bin: 'docker', prefix: ['compose'] };
  }
  const standalone = spawnSync('docker-compose', ['version'], { stdio: 'ignore' });
  if (standalone.status === 0) {
    return { bin: 'docker-compose', prefix: [] };
  }
  console.error('[deps] 未检测到可用的 docker compose 或 docker-compose，请先安装。');
  process.exit(1);
}

// 启动类命令前先检测 Docker Daemon 是否在线
if (userArgs.includes('up') || userArgs.includes('ps')) {
  const ping = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (ping.status !== 0) {
    console.error('[deps] Docker Daemon 未运行，请先启动容器运行时（例如：colima start）。');
    process.exit(1);
  }
}

const { bin, prefix } = resolveComposeCommand();
const res = spawnSync(bin, [...prefix, '-f', composeFile, ...userArgs], {
  stdio: 'inherit',
  cwd: process.cwd(),
});
process.exit(res.status ?? 1);
