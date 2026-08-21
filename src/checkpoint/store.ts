import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { withFileLock } from '../lib/fileLock.js';

import type { Checkpoint, RunContextCore } from '../fsm/types.js';

export const CHECKPOINT_FILE = 'checkpoint.json';
export const RUNS_INDEX_FILE = 'index.json';

/**
 * The core of a runs/index.json entry; the application extends it with its
 * own fields (case id, branch, …) via the updateRunsIndex/readRunsIndex generic.
 * */
export interface RunsIndexEntryBase {
  runId: string;
  finalState?: string;
  startedAt: string;
  finishedAt?: string;
}

/**
 * Atomic write: tmp file + rename, so a crashed process cannot leave a corrupt checkpoint.
 * */
const writeJsonAtomic = async (filePath: string, data: unknown): Promise<void> => {
  const tmpPath = `${filePath}.tmp`;

  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  await rename(tmpPath, filePath);
};

export const saveCheckpoint = <Ctx extends RunContextCore>(
  runsDir: string,
  checkpoint: Checkpoint<Ctx>
): Promise<void> => writeJsonAtomic(join(runsDir, CHECKPOINT_FILE), checkpoint);

export const loadCheckpoint = async <Ctx extends RunContextCore = RunContextCore>(
  runsDir: string
): Promise<Checkpoint<Ctx>> => {
  const raw = await readFile(join(runsDir, CHECKPOINT_FILE), 'utf-8');
  const parsed = JSON.parse(raw) as Checkpoint<Ctx>;

  if ((parsed.version as number) === 1) {
    throw new Error(
      'Checkpoint v1 predates the pipeline builder — resume is impossible (all v1 runs are terminal, restart the case from scratch)'
    );
  }

  if (parsed.version !== 2) {
    throw new Error(`Unsupported checkpoint version: ${String(parsed.version)}`);
  }

  // Fields added after the early v2 checkpoints: defaults for old runs.
  parsed.context.nodeRetries ??= {};
  parsed.context.retryHints ??= {};

  return parsed;
};

export const updateRunsIndex = async <E extends RunsIndexEntryBase>(
  runsRoot: string,
  entry: E
): Promise<void> => {
  const indexPath = join(runsRoot, RUNS_INDEX_FILE);

  // The lock directory lives next to the index — the runs root must exist
  // before the first entry is ever written.
  await mkdir(runsRoot, { recursive: true });

  // Lock around the whole read-modify-write section: without it, concurrent
  // processes (batch workers, a resume-run next to a batch) lose each other's entries.
  await withFileLock(indexPath, async () => {
    let entries: E[] = [];

    try {
      entries = JSON.parse(await readFile(indexPath, 'utf-8')) as E[];
    } catch {
      // No index yet — create it from scratch.
    }

    const existing = entries.findIndex((item) => item.runId === entry.runId);

    if (existing >= 0) {
      entries[existing] = { ...entries[existing], ...entry };
    } else {
      entries.push(entry);
    }

    await writeJsonAtomic(indexPath, entries);
  });
};

export const readRunsIndex = async <E extends RunsIndexEntryBase = RunsIndexEntryBase>(
  runsRoot: string
): Promise<E[]> => {
  try {
    return JSON.parse(await readFile(join(runsRoot, RUNS_INDEX_FILE), 'utf-8')) as E[];
  } catch {
    return [];
  }
};
