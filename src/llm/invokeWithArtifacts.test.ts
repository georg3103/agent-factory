import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LlmInstance, LlmInstanceCall } from './instance.js';
import type { LlmSessionRef } from './invokeWithArtifacts.js';
import { invokeWithArtifacts } from './invokeWithArtifacts.js';

import type { RunContextCore } from '../fsm/types.js';
import type { LlmResult, ProviderName } from './types.js';

/**
 * invokeWithArtifacts routing: the call is delegated to the node's LLM
 * instance (deps.llm); session affinity — resume only within the session's
 * provider.
 * */

let runsDir: string;

beforeEach(async () => {
  runsDir = await mkdtemp(join(tmpdir(), 'llm-invoke-'));
});

afterEach(async () => {
  await rm(runsDir, { recursive: true, force: true });
});

type Ctx = RunContextCore & LlmSessionRef;

const makeCtx = (overrides: Partial<Ctx> = {}): Ctx => ({
  runId: 'r',
  pipeline: 'default',
  runsDir,
  options: { verbose: false, settingOverrides: {}, settingDefaults: {} },
  repairAttempts: 0,
  nodeRetries: {},
  retryHints: {},
  priorAttemptSummaries: [],
  ...overrides,
});

const fakeLlm = (
  provider: ProviderName,
  model?: string
): { llm: LlmInstance; calls: LlmInstanceCall[] } => {
  const calls: LlmInstanceCall[] = [];

  return {
    llm: {
      provider,
      model,
      label: model ? `${provider}:${model}` : provider,
      invoke: async (invocation) => {
        calls.push(invocation);

        return {
          provider,
          resultText: 'ok',
          isError: false,
          timedOut: false,
          rateLimited: false,
          sessionId: `${provider}-session`,
          stderr: '',
          exitCode: 0,
        } satisfies LlmResult;
      },
      probe: async () => true,
    },
    calls,
  };
};

const call = { prompt: 'p', mode: 'read-only' as const, timeoutMs: 1_000, cwd: '/tmp' };

describe('invokeWithArtifacts: routing and session affinity', () => {
  it('the call goes to the node instance (deps.llm)', async () => {
    const { llm, calls } = fakeLlm('codex', 'gpt-5.1-codex');

    const result = await invokeWithArtifacts(makeCtx(), 'stage', call, { llm });

    expect(result.provider).toBe('codex');
    expect(calls).toHaveLength(1);
  });

  it('resume within the same provider keeps the session', async () => {
    const { llm, calls } = fakeLlm('claude', 'sonnet');
    const ctx = makeCtx({ llmSessionId: 'claude-abc', llmProvider: 'claude' });

    await invokeWithArtifacts(ctx, 'stage', { ...call, resume: true }, { llm });

    expect(calls[0].resumeSessionId).toBe('claude-abc');
  });

  it('a provider switch drops the resume — the session is fresh', async () => {
    const { llm, calls } = fakeLlm('codex', 'gpt-5.1-codex');
    const ctx = makeCtx({ llmSessionId: 'claude-abc', llmProvider: 'claude' });

    await invokeWithArtifacts(ctx, 'stage', { ...call, resume: true }, { llm });

    expect(calls[0].resumeSessionId).toBeUndefined();
  });

  it('without resume no session is passed even when the provider matches', async () => {
    const { llm, calls } = fakeLlm('claude', 'opus');
    const ctx = makeCtx({ llmSessionId: 'claude-abc', llmProvider: 'claude' });

    await invokeWithArtifacts(ctx, 'stage', call, { llm });

    expect(calls[0].resumeSessionId).toBeUndefined();
  });
});

/**
 * Limit waiting: a regular rate limit and a "silent stall" — a silent timeout
 * right after the reset, when the provider keeps throttling the call.
 * */
describe('invokeWithArtifacts: waiting out the subscription limit', () => {
  const result = (overrides: Partial<LlmResult>): LlmResult => ({
    provider: 'claude',
    resultText: 'ok',
    isError: false,
    timedOut: false,
    rateLimited: false,
    stderr: '',
    exitCode: 0,
    ...overrides,
  });

  const stall = result({ isError: true, timedOut: true, resultText: '', exitCode: null });

  const queuedInvoke = (queue: LlmResult[]) => {
    let calls = 0;

    return {
      invoke: async () => queue[Math.min(calls++, queue.length - 1)],
      callCount: () => calls,
    };
  };

  it('a silent timeout after a limit reset — wait again instead of returning an error', async () => {
    const queue = [result({ rateLimited: true, isError: true }), stall, result({})];
    const { invoke, callCount } = queuedInvoke(queue);
    let waits = 0;

    const final = await invokeWithArtifacts(makeCtx(), 'stage', call, {
      llm: fakeLlm('claude').llm,
      invoke,
      waitLimit: true,
      waitForReset: async () => {
        waits += 1;

        return true;
      },
    });

    expect(waits).toBe(2);
    expect(callCount()).toBe(3);
    expect(final.isError).toBe(false);
  });

  it('a silent timeout with no preceding limit is a genuine hang — returned as is', async () => {
    const { invoke, callCount } = queuedInvoke([stall]);

    const final = await invokeWithArtifacts(makeCtx(), 'stage', call, {
      llm: fakeLlm('claude').llm,
      invoke,
      waitLimit: true,
      waitForReset: async () => true,
    });

    expect(callCount()).toBe(1);
    expect(final.timedOut).toBe(true);
  });

  it('an endless silent stall is capped by the wait budget', async () => {
    const { invoke, callCount } = queuedInvoke([
      result({ rateLimited: true, isError: true }),
      stall,
    ]);
    let waits = 0;

    await invokeWithArtifacts(makeCtx(), 'stage', call, {
      llm: fakeLlm('claude').llm,
      invoke,
      waitLimit: true,
      waitForReset: async () => {
        waits += 1;

        return true;
      },
    });

    expect(waits).toBe(3);
    expect(callCount()).toBe(4);
  });
});
