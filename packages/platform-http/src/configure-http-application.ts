import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { AppConfigService, BOOTSTRAP_CONFIG, type BootstrapConfig } from '@nova-cbb/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { writeFile } from 'node:fs/promises';
import { Logger } from 'nestjs-pino';

export interface HttpApplicationOptions {
  description: string;
  generateOpenApiPath?: string;
  jsonBodyLimit?: string;
  title: string;
  version?: string;
}

export interface HttpApplicationResult {
  listen: boolean;
  port: number;
}

export async function configureHttpApplication(
  app: INestApplication,
  options: HttpApplicationOptions,
): Promise<HttpApplicationResult> {
  const config = app.get(AppConfigService).current;
  const bootstrap = app.get<BootstrapConfig>(BOOTSTRAP_CONFIG);
  const port = bootstrap.PORT ?? config.app.port;
  app.useLogger(app.get(Logger));
  // 所有应用通过同一入口获得一致的 HTTP 安全与输入边界，禁止各自重复配置产生漂移。
  app.use(helmet());
  const expressApp = app as NestExpressApplication;
  expressApp.set('trust proxy', config.app.trustProxy);
  expressApp.useBodyParser('json', { limit: options.jsonBodyLimit ?? '1mb' });
  app.enableCors({
    origin:
      config.http.corsOrigins.length === 0
        ? false
        : config.http.corsOrigins.split(',').map((origin) => origin.trim()),
    credentials: config.http.corsCredentials,
  });
  app.enableShutdownHooks();
  app.setGlobalPrefix(config.app.globalPrefix);
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  if (bootstrap.NODE_ENV !== 'production' || options.generateOpenApiPath) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle(options.title)
      .setDescription(options.description)
      .setVersion(options.version ?? '0.1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/openapi.json' });

    if (options.generateOpenApiPath) {
      // CI 生成契约时不监听端口，写入完成后主动释放全部资源。
      await writeFile(options.generateOpenApiPath, JSON.stringify(document, null, 2));
      await app.close();
      return { listen: false, port };
    }
  }

  return { listen: true, port };
}
