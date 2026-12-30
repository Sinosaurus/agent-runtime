import { loadBootstrapConfig } from '@nova-cbb/config';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { OpenTelemetryRuntime, type TelemetrySdk, telemetrySettings } from '../telemetry-runtime';

const mockTracerRegister = jest.fn();
const mockTracerShutdown = jest.fn().mockResolvedValue(undefined);
const mockMeterShutdown = jest.fn().mockResolvedValue(undefined);
const mockUnregisterInstrumentations = jest.fn();

jest.mock('@opentelemetry/api', () => ({
  metrics: { setGlobalMeterProvider: jest.fn() },
}));
jest.mock('@opentelemetry/instrumentation', () => ({
  registerInstrumentations: jest.fn(() => mockUnregisterInstrumentations),
}));
jest.mock('@opentelemetry/instrumentation-express', () => ({
  ExpressInstrumentation: jest.fn(() => ({ kind: 'express' })),
}));
jest.mock('@opentelemetry/instrumentation-http', () => ({
  HttpInstrumentation: jest.fn(() => ({ kind: 'http' })),
}));
jest.mock('@opentelemetry/instrumentation-ioredis', () => ({
  IORedisInstrumentation: jest.fn(() => ({ kind: 'ioredis' })),
}));
jest.mock('@opentelemetry/instrumentation-nestjs-core', () => ({
  NestInstrumentation: jest.fn(() => ({ kind: 'nestjs' })),
}));
jest.mock('@opentelemetry/instrumentation-pg', () => ({
  PgInstrumentation: jest.fn(() => ({ kind: 'pg' })),
}));
jest.mock('@opentelemetry/instrumentation-pino', () => ({
  PinoInstrumentation: jest.fn(() => ({ kind: 'pino' })),
}));
jest.mock('@opentelemetry/instrumentation-runtime-node', () => ({
  RuntimeNodeInstrumentation: jest.fn(() => ({ kind: 'runtime-node' })),
}));
jest.mock('@opentelemetry/exporter-metrics-otlp-proto', () => ({
  OTLPMetricExporter: jest.fn(),
}));
jest.mock('@opentelemetry/exporter-trace-otlp-proto', () => ({
  OTLPTraceExporter: jest.fn(),
}));
jest.mock('@opentelemetry/resources', () => ({
  resourceFromAttributes: jest.fn((value) => value),
}));
jest.mock('@opentelemetry/sdk-metrics', () => ({
  MeterProvider: jest.fn(() => ({ shutdown: mockMeterShutdown })),
  PeriodicExportingMetricReader: jest.fn(),
}));
jest.mock('@opentelemetry/sdk-trace-node', () => ({
  BatchSpanProcessor: jest.fn(),
  NodeTracerProvider: jest.fn(() => ({
    register: mockTracerRegister,
    shutdown: mockTracerShutdown,
  })),
  ParentBasedSampler: jest.fn(),
  TraceIdRatioBasedSampler: jest.fn(),
}));

describe('OpenTelemetryRuntime', () => {
  beforeEach(() => jest.clearAllMocks());

  it('derives safe OTLP signal endpoints and service identity from bootstrap configuration', () => {
    const settings = telemetrySettings(
      loadBootstrapConfig({
        NODE_ENV: 'production',
        APOLLO_ENABLED: 'true',
        APOLLO_APP_ID: 'orders-rest',
        OTEL_ENABLED: 'true',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.internal:4318/base/',
        OTEL_TRACE_SAMPLE_RATIO: '0.25',
      }),
    );

    expect(settings).toEqual({
      enabled: true,
      serviceName: 'orders-rest',
      environment: 'production',
      tracesUrl: 'http://collector.internal:4318/base/v1/traces',
      metricsUrl: 'http://collector.internal:4318/base/v1/metrics',
      exportIntervalMs: 60_000,
      traceSampleRatio: 0.25,
    });
  });

  it('stays inert when disabled so offline environments need no collector', async () => {
    const factory = jest.fn();
    const runtime = new OpenTelemetryRuntime(loadBootstrapConfig({}), factory);

    expect(runtime.start()).toBe(false);
    expect(factory).not.toHaveBeenCalled();
    await runtime.shutdown();
  });

  it('starts once and flushes the SDK exactly once during shutdown', async () => {
    const sdk: TelemetrySdk = {
      start: jest.fn(),
      shutdown: jest.fn().mockResolvedValue(undefined),
    };
    const factory = jest.fn(() => sdk);
    const runtime = new OpenTelemetryRuntime(
      loadBootstrapConfig({ OTEL_ENABLED: 'true', OTEL_SERVICE_NAME: 'inventory-rest' }),
      factory,
    );

    expect(runtime.start()).toBe(true);
    expect(runtime.start()).toBe(false);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(sdk.start).toHaveBeenCalledTimes(1);

    await runtime.shutdown();
    await runtime.shutdown();
    expect(sdk.shutdown).toHaveBeenCalledTimes(1);
  });

  it('constructs the production SDK only when telemetry is enabled', async () => {
    const runtime = new OpenTelemetryRuntime(
      loadBootstrapConfig({ OTEL_ENABLED: 'true', OTEL_SERVICE_NAME: 'payments-rest' }),
    );

    expect(runtime.start()).toBe(true);
    expect(NodeTracerProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: expect.objectContaining({ 'service.name': 'payments-rest' }),
        spanProcessors: expect.any(Array),
      }),
    );
    expect(registerInstrumentations).toHaveBeenCalledWith(
      expect.objectContaining({
        instrumentations: [
          { kind: 'http' },
          { kind: 'express' },
          { kind: 'nestjs' },
          { kind: 'pg' },
          { kind: 'ioredis' },
          { kind: 'pino' },
          { kind: 'runtime-node' },
        ],
      }),
    );
    expect(mockTracerRegister).toHaveBeenCalledTimes(1);

    await runtime.shutdown();
    expect(mockUnregisterInstrumentations).toHaveBeenCalledTimes(1);
    expect(mockTracerShutdown).toHaveBeenCalledTimes(1);
    expect(mockMeterShutdown).toHaveBeenCalledTimes(1);
  });
});
