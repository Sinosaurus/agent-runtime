import { metrics } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import {
  BatchSpanProcessor,
  NodeTracerProvider,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace-node';
import type { BootstrapConfig } from '@nova-cbb/config';

export interface TelemetrySettings {
  enabled: boolean;
  serviceName: string;
  environment: BootstrapConfig['NODE_ENV'];
  tracesUrl: string;
  metricsUrl: string;
  exportIntervalMs: number;
  traceSampleRatio: number;
}

export interface TelemetrySdk {
  start(): void;
  shutdown(): Promise<void>;
}

export type TelemetrySdkFactory = (settings: TelemetrySettings) => TelemetrySdk;

function signalUrl(endpoint: string, signal: 'traces' | 'metrics'): string {
  const normalized = endpoint.endsWith('/') ? endpoint : `${endpoint}/`;
  return new URL(`v1/${signal}`, normalized).toString();
}

export function telemetrySettings(config: BootstrapConfig): TelemetrySettings {
  return {
    enabled: config.OTEL_ENABLED,
    serviceName: config.OTEL_SERVICE_NAME ?? config.APOLLO_APP_ID,
    environment: config.NODE_ENV,
    tracesUrl: signalUrl(config.OTEL_EXPORTER_OTLP_ENDPOINT, 'traces'),
    metricsUrl: signalUrl(config.OTEL_EXPORTER_OTLP_ENDPOINT, 'metrics'),
    exportIntervalMs: config.OTEL_EXPORT_INTERVAL_MS,
    traceSampleRatio: config.OTEL_TRACE_SAMPLE_RATIO,
  };
}

function createSdk(settings: TelemetrySettings): TelemetrySdk {
  const resource = resourceFromAttributes({
    'service.name': settings.serviceName,
    'deployment.environment.name': settings.environment,
  });
  const tracerProvider = new NodeTracerProvider({
    resource,
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(settings.traceSampleRatio),
    }),
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter({ url: settings.tracesUrl }))],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: settings.metricsUrl }),
        exportIntervalMillis: settings.exportIntervalMs,
      }),
    ],
  });
  // 只启用框架实际使用的插桩，避免自动加载无关库并增加冷启动和采集噪声。
  const instrumentations = [
    new HttpInstrumentation(),
    new ExpressInstrumentation(),
    new NestInstrumentation(),
    new PgInstrumentation(),
    new IORedisInstrumentation(),
    new PinoInstrumentation(),
    new RuntimeNodeInstrumentation(),
  ];
  let unregisterInstrumentations: (() => void) | undefined;

  return {
    start() {
      tracerProvider.register();
      metrics.setGlobalMeterProvider(meterProvider);
      unregisterInstrumentations = registerInstrumentations({
        instrumentations,
        tracerProvider,
        meterProvider,
      });
    },
    async shutdown() {
      unregisterInstrumentations?.();
      unregisterInstrumentations = undefined;
      await Promise.all([tracerProvider.shutdown(), meterProvider.shutdown()]);
    },
  };
}

export class OpenTelemetryRuntime {
  private sdk?: TelemetrySdk;
  private readonly settings: TelemetrySettings;

  constructor(
    config: BootstrapConfig,
    private readonly sdkFactory: TelemetrySdkFactory = createSdk,
  ) {
    this.settings = telemetrySettings(config);
  }

  start(): boolean {
    // disabled 或重复调用时保持幂等，便于离线环境完全不创建 exporter。
    if (!this.settings.enabled || this.sdk) return false;
    const sdk = this.sdkFactory(this.settings);
    sdk.start();
    this.sdk = sdk;
    return true;
  }

  async shutdown(): Promise<void> {
    const sdk = this.sdk;
    this.sdk = undefined;
    if (sdk) await sdk.shutdown();
  }
}
