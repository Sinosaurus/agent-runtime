import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { isLocalStandaloneMode } from '@nova-cbb/config';
import { configureHttpApplication } from '@nova-cbb/platform-http';

function loadLocalStandaloneEnv(): void {
  if (!isLocalStandaloneMode()) return;

  const candidates = [
    resolve(process.cwd(), '.env.local'),
    resolve(process.cwd(), '../../.env.local'),
  ];
  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      process.loadEnvFile(envPath);
      break;
    }
  }
}

async function bootstrap(): Promise<void> {
  loadLocalStandaloneEnv();
  // 动态导入 AppModule，确保本地 .env.local 在模块装饰器求值前已加载生效。
  const { AppModule } = await import('./app.module');
  // 缓冲启动日志，待 Pino 接管后再按统一格式输出。
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const openApiOutputPath =
    process.env.GENERATE_OPENAPI === 'true'
      ? process.env.OPENAPI_OUTPUT_PATH?.trim() || 'openapi.rest.json'
      : undefined;

  const result = await configureHttpApplication(app, {
    title: 'Nova Business Service API',
    description: '企业级业务主服务（内置多格式文档智能体与对外 MCP Server 能力）',
    jsonBodyLimit: '25mb',
    // OpenAPI 生成复用真实启动链路，写完文件后 configureHttpApplication 会主动关闭应用。
    generateOpenApiPath: openApiOutputPath,
  });
  if (result.listen) {
    await app.listen(result.port, '0.0.0.0');
  }
}

void bootstrap().catch((error: unknown) => {
  console.error('Failed to bootstrap application', error);
  process.exit(1);
});
