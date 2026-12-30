import { DynamicModule, Global, Module } from '@nestjs/common';
import {
  AppConfigService,
  ApplicationConfigModule,
  BOOTSTRAP_CONFIG,
  type BootstrapConfig,
} from '@nova-cbb/config';
import { LoggerModule } from 'nestjs-pino';
import { createLoggerConfig } from './logger.config';
import { AppLogger } from './app-logger.service';
import { LogContextService } from './log-context.service';

@Global()
@Module({})
export class StructuredLoggerModule {
  static forRoot(): DynamicModule {
    return {
      global: true,
      module: StructuredLoggerModule,
      imports: [
        ApplicationConfigModule,
        LoggerModule.forRootAsync({
          imports: [ApplicationConfigModule],
          inject: [AppConfigService, BOOTSTRAP_CONFIG],
          useFactory: (config: AppConfigService, bootstrap: BootstrapConfig) =>
            createLoggerConfig(config.current, bootstrap.NODE_ENV),
        }),
      ],
      providers: [LogContextService, AppLogger],
      exports: [LoggerModule, LogContextService, AppLogger],
    };
  }
}
