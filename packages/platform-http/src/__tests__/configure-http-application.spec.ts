import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import {
  AppConfigService,
  BOOTSTRAP_CONFIG,
  loadBootstrapConfig,
  parseApplicationConfig,
} from '@nova-cbb/config';
import { writeFile } from 'node:fs/promises';
import { Logger } from 'nestjs-pino';
import { configureHttpApplication } from '../configure-http-application';

jest.mock('node:fs/promises', () => ({ writeFile: jest.fn() }));

describe('configureHttpApplication', () => {
  afterEach(() => jest.restoreAllMocks());

  it('applies the production HTTP security boundary and does not expose Swagger', async () => {
    const { app, calls } = createApp(
      {
        app: { globalPrefix: 'internal', port: 3000, trustProxy: true },
        http: { corsOrigins: 'https://one.example, https://two.example', corsCredentials: false },
      },
      { NODE_ENV: 'production', APOLLO_ENABLED: 'true', PORT: '3100' },
    );
    const swagger = jest.spyOn(SwaggerModule, 'createDocument');

    await expect(
      configureHttpApplication(app, { title: 'REST API', description: 'Internal API' }),
    ).resolves.toEqual({ listen: true, port: 3100 });

    expect(calls.useLogger).toHaveBeenCalledWith(calls.pinoLogger);
    expect(calls.use).toHaveBeenCalledWith(expect.any(Function));
    expect(calls.set).toHaveBeenCalledWith('trust proxy', true);
    expect(calls.useBodyParser).toHaveBeenCalledWith('json', { limit: '1mb' });
    expect(calls.enableCors).toHaveBeenCalledWith({
      origin: ['https://one.example', 'https://two.example'],
      credentials: false,
    });
    expect(calls.enableShutdownHooks).toHaveBeenCalledTimes(1);
    expect(calls.setGlobalPrefix).toHaveBeenCalledWith('internal');
    expect(calls.useGlobalPipes).toHaveBeenCalledWith(expect.any(ValidationPipe));
    expect(swagger).not.toHaveBeenCalled();
  });

  it('disables CORS for an empty allow-list and exposes Swagger outside production', async () => {
    const { app, calls } = createApp({}, { NODE_ENV: 'test' });
    const document = { openapi: '3.0.0', info: {}, paths: {} } as OpenAPIObject;
    const createDocument = jest.spyOn(SwaggerModule, 'createDocument').mockReturnValue(document);
    const setup = jest.spyOn(SwaggerModule, 'setup').mockImplementation();

    await expect(
      configureHttpApplication(app, { title: 'Web API', description: 'BFF', version: '1.2.3' }),
    ).resolves.toEqual({ listen: true, port: 3000 });

    expect(calls.enableCors).toHaveBeenCalledWith({ origin: false, credentials: true });
    expect(createDocument).toHaveBeenCalledWith(
      app,
      expect.objectContaining({
        info: expect.objectContaining({ title: 'Web API', description: 'BFF', version: '1.2.3' }),
      }),
    );
    expect(setup).toHaveBeenCalledWith('docs', app, document, {
      jsonDocumentUrl: 'docs/openapi.json',
    });
  });

  it('writes OpenAPI and closes without listening when generation is requested', async () => {
    const { app, calls } = createApp({}, { NODE_ENV: 'production', APOLLO_ENABLED: 'true' });
    const document = { openapi: '3.0.0', info: {}, paths: {} } as OpenAPIObject;
    jest.spyOn(SwaggerModule, 'createDocument').mockReturnValue(document);
    jest.spyOn(SwaggerModule, 'setup').mockImplementation();
    jest.mocked(writeFile).mockResolvedValue();

    await expect(
      configureHttpApplication(app, {
        title: 'REST API',
        description: 'Internal API',
        generateOpenApiPath: '/tmp/rest-openapi.json',
      }),
    ).resolves.toEqual({ listen: false, port: 3000 });

    expect(writeFile).toHaveBeenCalledWith(
      '/tmp/rest-openapi.json',
      JSON.stringify(document, null, 2),
    );
    expect(calls.close).toHaveBeenCalledTimes(1);
  });
});

function createApp(
  configInput: Record<string, unknown>,
  bootstrapInput: Record<string, unknown>,
): {
  app: NestExpressApplication;
  calls: AppCalls;
} {
  const config = { current: parseApplicationConfig(configInput) } as AppConfigService;
  const bootstrap = loadBootstrapConfig(bootstrapInput);
  const pinoLogger = {};
  const providers = new Map<unknown, unknown>([
    [AppConfigService, config],
    [BOOTSTRAP_CONFIG, bootstrap],
    [Logger, pinoLogger],
  ]);
  const calls = {
    pinoLogger,
    useLogger: jest.fn(),
    use: jest.fn(),
    set: jest.fn(),
    useBodyParser: jest.fn(),
    enableCors: jest.fn(),
    enableShutdownHooks: jest.fn(),
    setGlobalPrefix: jest.fn(),
    useGlobalPipes: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
  };
  return {
    app: {
      get: jest.fn((token: unknown) => providers.get(token)),
      ...calls,
    } as unknown as NestExpressApplication,
    calls,
  };
}

interface AppCalls {
  pinoLogger: object;
  useLogger: jest.Mock;
  use: jest.Mock;
  set: jest.Mock;
  useBodyParser: jest.Mock;
  enableCors: jest.Mock;
  enableShutdownHooks: jest.Mock;
  setGlobalPrefix: jest.Mock;
  useGlobalPipes: jest.Mock;
  close: jest.Mock;
}
