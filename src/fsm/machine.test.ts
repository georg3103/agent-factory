import type { MachineHooks } from './machine.js';
import { StateMachine } from './machine.js';

import type { Executor, OutcomeRecord, RunContextCore, Transition } from './types.js';

interface TestCtx extends RunContextCore {
  folded?: string;
}

const makeCtx = (): TestCtx => ({
  runId: 'run-1',
  pipeline: 'test',
  runsDir: '/tmp/none',
  options: { verbose: false, settingOverrides: {}, settingDefaults: {} },
  repairAttempts: 0,
  nodeRetries: {},
  retryHints: {},
  priorAttemptSummaries: [],
});

const doneExecutor: Executor<TestCtx> = {
  state: 'DONE',
  execute: () => Promise.resolve({ type: 'ok' }),
};

const failedExecutor: Executor<TestCtx> = {
  state: 'FAILED',
  execute: () => Promise.resolve({ type: 'ok' }),
};

const okTransition: Transition<TestCtx> = {
  from: 'A',
  event: 'ok',
  to: 'DONE',
  onTransition: (ctx, event) => {
    ctx.folded = ((event as { provides?: { value?: string } }).provides ?? {}).value;
  },
};

const fatalTransition: Transition<TestCtx> = { from: 'A', event: 'fatal', to: 'FAILED' };

/**
 * In-memory hooks: the outcome journal survives a machine "restart" —
 * a second run with the same array models a resume after a crash.
 * */
const makeHooks = (journal: OutcomeRecord[]): MachineHooks<TestCtx> => ({
  saveCheckpoint: () => Promise.resolve(),
  appendAudit: () => Promise.resolve(),
  appendOutcome: (record) => {
    journal.push(structuredClone(record));

    return Promise.resolve();
  },
  findOutcome: (seq, state) =>
    Promise.resolve(journal.find((record) => record.seq === seq && record.state === state)),
  persistDelayMs: 0,
});

describe('StateMachine — outcome journal (exactly-once recording)', () => {
  it('writes the ok outcome to the journal before the fold', async () => {
    const journal: OutcomeRecord[] = [];
    const executeA = vi.fn().mockResolvedValue({ type: 'ok', provides: { value: 'result-A' } });
    const machine = new StateMachine<TestCtx>(
      { A: { state: 'A', execute: executeA }, DONE: doneExecutor },
      [okTransition],
      makeHooks(journal)
    );

    const { finalState, context } = await machine.run('A', makeCtx());

    expect(finalState).toBe('DONE');
    expect(context.folded).toBe('result-A');
    expect(context.seq).toBe(1);
    expect(journal).toEqual([
      {
        seq: 0,
        state: 'A',
        event: { type: 'ok', provides: { value: 'result-A' } },
        ts: expect.any(String),
      },
    ]);
  });

  it('resume with a recorded outcome replays the fold without re-executing the node', async () => {
    const journal: OutcomeRecord[] = [];
    const executeA = vi.fn().mockResolvedValue({ type: 'ok', provides: { value: 'result-A' } });
    const hooks = makeHooks(journal);
    const first = new StateMachine<TestCtx>(
      { A: { state: 'A', execute: executeA }, DONE: doneExecutor },
      [okTransition],
      hooks
    );

    await first.run('A', makeCtx());
    expect(executeA).toHaveBeenCalledTimes(1);

    // Crash between recording the outcome and the next checkpoint: resume starts
    // from the checkpoint of state A (seq 0, before the fold) — but the outcome is already journaled.
    const second = new StateMachine<TestCtx>(
      { A: { state: 'A', execute: executeA }, DONE: doneExecutor },
      [okTransition],
      hooks
    );
    const { finalState, context } = await second.run('A', makeCtx());

    expect(executeA).toHaveBeenCalledTimes(1);
    expect(finalState).toBe('DONE');
    expect(context.folded).toBe('result-A');
  });

  it('non-ok outcomes (fatal) are not journaled — resume will execute the node again', async () => {
    const journal: OutcomeRecord[] = [];
    const executeA = vi.fn().mockResolvedValue({ type: 'fatal', error: 'subscription limit' });
    const machine = new StateMachine<TestCtx>(
      { A: { state: 'A', execute: executeA }, FAILED: failedExecutor },
      [fatalTransition],
      makeHooks(journal)
    );

    const { finalState } = await machine.run('A', makeCtx());

    expect(finalState).toBe('FAILED');
    expect(journal).toEqual([]);
  });
});

describe('StateMachine — durable-write resilience', () => {
  it('survives a transient checkpoint failure by retrying', async () => {
    const saveCheckpoint = vi
      .fn()
      .mockRejectedValueOnce(new Error('EIO'))
      .mockRejectedValueOnce(new Error('EIO'))
      .mockResolvedValue(undefined);
    const machine = new StateMachine<TestCtx>(
      {
        A: { state: 'A', execute: () => Promise.resolve({ type: 'ok', provides: {} }) },
        DONE: doneExecutor,
      },
      [okTransition],
      {
        saveCheckpoint,
        appendAudit: () => Promise.resolve(),
        persistDelayMs: 0,
      }
    );

    const { finalState } = await machine.run('A', makeCtx());

    expect(finalState).toBe('DONE');
    expect(saveCheckpoint).toHaveBeenCalledTimes(3);
  });

  it('a persistent checkpoint failure kills the run once attempts are exhausted', async () => {
    const saveCheckpoint = vi.fn().mockRejectedValue(new Error('ENOSPC'));
    const machine = new StateMachine<TestCtx>(
      {
        A: { state: 'A', execute: () => Promise.resolve({ type: 'ok', provides: {} }) },
        DONE: doneExecutor,
      },
      [okTransition],
      {
        saveCheckpoint,
        appendAudit: () => Promise.resolve(),
        persistDelayMs: 0,
      }
    );

    await expect(machine.run('A', makeCtx())).rejects.toThrow('ENOSPC');
    expect(saveCheckpoint).toHaveBeenCalledTimes(3);
  });
});
