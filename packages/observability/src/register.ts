import { loadBootstrapConfig } from '@nova-cbb/config';
import { OpenTelemetryRuntime } from './telemetry-runtime';

const runtime = new OpenTelemetryRuntime(loadBootstrapConfig(process.env));
// 本文件必须通过 node --require 预加载，确保业务依赖首次 import 前完成插桩。
runtime.start();

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  void runtime.shutdown().catch((error: unknown) => {
    // 此时结构化日志可能尚未启动或已经关闭，只能把 flush 失败写入 stderr。
    console.error('Failed to shut down OpenTelemetry', error);
  });
};

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.once('beforeExit', shutdown);
