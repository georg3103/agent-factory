import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CHECKPOINT_FILE,
  loadCheckpoint,
  readRunsIndex,
  saveCheckpoint,
  updateRunsIndex,
} from './store.js';

import type { Checkpoint, RunContextCore } from '../fsm/types.js';

/**
 * A context with domain fields on top of the core — like a real application's.
 * */
type TestCtx = RunContextCore & {
  caseId: number;
  files: string[];
  gitBaseSha: string;
  preexistingDirty: string[];
};

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'checkpoint-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const checkpoint: Checkpoint<TestCtx> = {
  version: 2,
  runId: 'run-1',
  pipeline: { name: 'default', hash: 'a'.repeat(40) },
  state: 'ANALYZE',
  context: {
    runId: 'run-1',
    caseId: 1,
    pipeline: 'default',
    runsDir: '/tmp/run-1',
    options: { verbose: false, settingOverrides: {}, settingDefaults: {} },
    files: [],
    repairAttempts: 0,
    nodeRetries: {},
    retryHints: {},
    priorAttemptSummaries: [],
    gitBaseSha: '',
    preexistingDirty: [],
  },
  updatedAt: new Date().toISOString(),
};

describe('checkpoint store', () => {
  it('writes and reads v2 with pipeline meta', async () => {
    await saveCheckpoint(dir, checkpoint);

    const loaded = await loadCheckpoint(dir);

    expect(loaded.pipeline).toEqual({ name: 'default', hash: 'a'.repeat(40) });
    expect(loaded.state).toBe('ANALYZE');
  });

  it('v1 (predates the pipeline builder) — a clear rejection', async () => {
    await writeFile(
      join(dir, CHECKPOINT_FILE),
      JSON.stringify({ version: 1, runId: 'old', state: 'FIX', context: {} }),
      'utf-8'
    );

    await expect(loadCheckpoint(dir)).rejects.toThrow('predates the pipeline builder');
  });

  it('unknown version — rejection', async () => {
    await writeFile(
      join(dir, CHECKPOINT_FILE),
      JSON.stringify({ version: 3, runId: 'future' }),
      'utf-8'
    );

    await expect(loadCheckpoint(dir)).rejects.toThrow('Unsupported checkpoint version');
  });

  it('updateRunsIndex creates a missing runs root instead of hanging on the lock', async () => {
    const runsRoot = join(dir, 'not', 'created', 'yet');

    await updateRunsIndex(runsRoot, { runId: 'run-1', startedAt: '2026-01-01T00:00:00Z' });

    expect(await readRunsIndex(runsRoot)).toEqual([
      { runId: 'run-1', startedAt: '2026-01-01T00:00:00Z' },
    ]);
  });
});
