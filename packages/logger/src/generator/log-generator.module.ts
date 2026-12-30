import { Module, type DynamicModule, type InjectionToken } from '@nestjs/common';
import { LogGeneratorService } from './log-generator.service';
import { LOG_GENERATOR_OPTIONS, type LogGeneratorOptions } from './types';

export interface LogGeneratorAsyncOptions {
  inject?: InjectionToken[];
  useFactory: (...args: unknown[]) => LogGeneratorOptions | Promise<LogGeneratorOptions>;
}

@Module({})
export class LogGeneratorModule {
  static forRoot(options: LogGeneratorOptions): DynamicModule {
    return {
      module: LogGeneratorModule,
      providers: [
        {
          provide: LOG_GENERATOR_OPTIONS,
          useValue: options,
        },
        LogGeneratorService,
      ],
      exports: [LogGeneratorService],
    };
  }

  static forRootAsync(options: LogGeneratorAsyncOptions): DynamicModule {
    return {
      module: LogGeneratorModule,
      providers: [
        {
          provide: LOG_GENERATOR_OPTIONS,
          inject: options.inject ?? [],
          useFactory: options.useFactory,
        },
        LogGeneratorService,
      ],
      exports: [LogGeneratorService],
    };
  }
}
