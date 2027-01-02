import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AppConfig } from '../src/config.js';
import { InteractionHub } from '../src/services/interaction-hub.js';

const minimalConfig = {
  redisMode: 'none',
  redisUrl: '',
  redisNodes: '',
  redisUsername: '',
  redisPassword: '',
  redisTls: false,
  redisSentinelName: '',
} as AppConfig;

describe('InteractionHub', () => {
  it('delivers allow/deny decision for matching sessionId and rejects mismatch', async () => {
    const hub = new InteractionHub(minimalConfig);
    const waitPromise = hub.waitForDecision('int-1', 'sess-a', 5_000);

    const mismatch = await hub.submitDecision('int-1', 'sess-b', { decision: 'allow' });
    assert.equal(mismatch.delivered, false);
    assert.match(mismatch.reason ?? '', /mismatch/i);

    const ok = await hub.submitDecision('int-1', 'sess-a', {
      decision: 'allow',
      message: 'approved',
    });
    assert.equal(ok.delivered, true);

    const decision = await waitPromise;
    assert.equal(decision.decision, 'allow');
    assert.equal(decision.message, 'approved');
  });

  it('returns deny immediately when AbortSignal is already aborted (no hang)', async () => {
    const hub = new InteractionHub(minimalConfig);
    const ac = new AbortController();
    ac.abort();

    const decision = await hub.waitForDecision('int-pre-aborted', 'sess-a', 60_000, ac.signal);
    assert.equal(decision.decision, 'deny');
    assert.match(decision.message ?? '', /disconnected/i);
  });

  it('resolves with deny when aborted while waiting', async () => {
    const hub = new InteractionHub(minimalConfig);
    const ac = new AbortController();
    const waitPromise = hub.waitForDecision('int-mid-abort', 'sess-a', 60_000, ac.signal);

    setTimeout(() => ac.abort(), 20);
    const decision = await waitPromise;
    assert.equal(decision.decision, 'deny');
    assert.match(decision.message ?? '', /disconnected/i);
  });

  it('times out and denies when no decision arrives', async () => {
    const hub = new InteractionHub(minimalConfig);
    const decision = await hub.waitForDecision('int-timeout', 'sess-a', 30);
    assert.equal(decision.decision, 'deny');
    assert.match(decision.message ?? '', /timed out/i);
  });
});
