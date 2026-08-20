import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { waitForLimitReset } from '../lib/limitWait.js';
import type { LlmInstance } from './instance.js';
import type { LlmSessionRef } from './invokeWithArtifacts.js';
import { invokeWithArtifacts } from './invokeWithArtifacts.js';

import type { RunContextCore } from '../fsm/types.js';
import type { LlmResult } from './types.js';

const noSleep = async () => undefined;

describe('waitForLimitReset', () => {
  it('returns true when the probe shows the limit has reset', async () => {
    const probes = [false, false, true];
    const restored = await waitForLimitReset({
      probe: async () => probes.shift() ?? true,
      sleepFn: noSleep,
      pollIntervalMs: 1,
      maxWaitMs: 60_000,
    });

    expect(restored).toBe(true);
    expect(probes).toHaveLength(0);
  });

  it('returns false when the deadline is exhausted', async () => {
    const restored = await waitForLimitReset({
      probe: async () => false,
      sleepFn: () => delay(5),
      pollIntervalMs: 1,
      maxWaitMs: 10,
    });

    expect(restored).toBe(false);
  });
});

describe('invokeWithArtifacts + waitLimit', () => {
  let runsDir: string;

  beforeEach(async () => {
    runsDir = await mkdtemp(join(tmpdir(), 'invoke-wait-'));
  });

  afterEach(async () => {
    await rm(runsDir, { recursive: true, force: true });
  });

  const makeCtx = (): RunContextCore & LlmSessionRef => ({
    runId: 'r',
    pipeline: 'default',
    runsDir,
    options: { verbose: false, settingOverrides: {}, settingDefaults: {} },
    repairAttempts: 0,
    nodeRetries: {},
    retryHints: {},
    priorAttemptSummaries: [],
  });

  const llm: LlmInstance = {
    provider: 'claude',
    label: 'claude',
    invoke: async () => {
      throw new Error('in these tests the call is always overridden via deps.invoke');
    },
    probe: async () => true,
  };

  const limited: LlmResult = {
    provider: 'claude',
    resultText: "You've hit your session limit",
    isError: true,
    timedOut: false,
    rateLimited: true,
    stderr: '',
    exitCode: 1,
  };

  const success: LlmResult = {
    provider: 'claude',
    resultText: 'ok',
    isError: false,
    timedOut: false,
    rateLimited: false,
    sessionId: 's1',
    stderr: '',
    exitCode: 0,
  };

  const invocation = {
    prompt: 'p',
    mode: 'read-only' as const,
    maxTurns: 1,
    timeoutMs: 1_000,
    cwd: '/tmp',
  };

  it('with waitLimit: waits for the reset and retries the call', async () => {
    const results = [limited, success];
    let waits = 0;

    const result = await invokeWithArtifacts(makeCtx(), 'stage', invocation, {
      llm,
      waitLimit: true,
      invoke: async () => results.shift() ?? success,
      waitForReset: async () => {
        waits += 1;

        return true;
      },
    });

    expect(waits).toBe(1);
    expect(result.rateLimited).toBe(false);
    expect(result.sessionId).toBe('s1');
  });

  it('without waitLimit: rateLimited is returned immediately, no waiting', async () => {
    let waits = 0;

    const result = await invokeWithArtifacts(makeCtx(), 'stage', invocation, {
      llm,
      invoke: async () => limited,
      waitForReset: async () => {
        waits += 1;

        return true;
      },
    });

    expect(waits).toBe(0);
    expect(result.rateLimited).toBe(true);
  });

  it('wait deadline exhausted — rateLimited is returned (the regular fatal)', async () => {
    const result = await invokeWithArtifacts(makeCtx(), 'stage', invocation, {
      llm,
      waitLimit: true,
      invoke: async () => limited,
      waitForReset: async () => false,
    });

    expect(result.rateLimited).toBe(true);
  });
});
