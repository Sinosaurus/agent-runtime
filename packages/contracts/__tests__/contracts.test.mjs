import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  DocumentFormatSchema,
  ParserTypeSchema,
  LlmProviderSchema,
  IocTypeSchema,
  MqMessageEnvelopeSchema,
} = require('../dist/index.js');

test('accepts valid document, parser, LLM provider, and IOC contracts', () => {
  assert.equal(DocumentFormatSchema.safeParse('pdf').success, true);
  assert.equal(ParserTypeSchema.safeParse('mineru').success, true);
  assert.equal(LlmProviderSchema.safeParse('vllm').success, true);
  assert.equal(IocTypeSchema.safeParse('sha256').success, true);
});

test('rejects unknown enum values in agent contracts', () => {
  assert.equal(DocumentFormatSchema.safeParse('exe').success, false);
  assert.equal(ParserTypeSchema.safeParse('unknown-ocr').success, false);
  assert.equal(LlmProviderSchema.safeParse('openai').success, false);
  assert.equal(IocTypeSchema.safeParse('email').success, false);
});

test('accepts valid RocketMQ JSON message envelopes and rejects schema drift', () => {
  const validEnvelope = {
    messageId: '92fe2a77-65f8-4e73-95f9-0d0548183d87',
    eventType: 'document.parse.completed',
    sourceService: 'nova-business-service',
    traceId: 'trace-123',
    timestamp: '2026-12-01T00:00:00.000Z',
    schemaVersion: '1.0',
    payload: { parseRunId: 'run-1' },
  };
  assert.equal(MqMessageEnvelopeSchema.safeParse(validEnvelope).success, true);
  assert.equal(
    MqMessageEnvelopeSchema.safeParse({ ...validEnvelope, unexpectedField: true }).success,
    false,
  );
  assert.equal(
    MqMessageEnvelopeSchema.safeParse({ ...validEnvelope, timestamp: 'not-iso' }).success,
    false,
  );
});
