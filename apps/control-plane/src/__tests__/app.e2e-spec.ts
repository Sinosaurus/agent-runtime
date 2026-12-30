import { Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureHttpApplication } from '@nova-cbb/platform-http';
import request from 'supertest';
import { AppModule } from '../app.module';
import { DatabaseModule } from '../infra/database/database.module';
import { MinioModule } from '../infra/minio/minio.module';
import { MqModule } from '../infra/mq/mq.module';
import { RedisModule } from '../infra/redis/redis.module';
import { AgentModule } from '../modules/agent/agent.module';
import { BusinessModule } from '../modules/business/business.module';
import { McpModule } from '../modules/mcp/mcp.module';

@Module({})
class TestEmptyModule {}

describe('Nova Business Service bootstrap (smoke)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const builder = Test.createTestingModule({ imports: [AppModule] });
    for (const externalModule of [
      DatabaseModule,
      MinioModule,
      RedisModule,
      MqModule,
      BusinessModule,
      AgentModule,
      McpModule,
    ]) {
      builder.overrideModule(externalModule).useModule(TestEmptyModule);
    }
    const module = await builder.compile();
    app = module.createNestApplication({ bufferLogs: true });
    await configureHttpApplication(app, {
      title: 'PDF Agent & MCP Service',
      description: 'PDF 解析、原文 bbox 反推智能体与对外 MCP 服务',
    });
    await app.init();
  });

  afterAll(async () => app.close());

  it('starts independently and exposes the liveness probe', async () => {
    const response = await request(app.getHttpServer()).get('/api/health/live');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });
});
