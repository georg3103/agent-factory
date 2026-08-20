import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Durable steps inside a node's run() (analogous to step.do in durable-workflow
 * runtimes such as Cloudflare Workflows): a step's result is written to an
 * artifact BEFORE resolving, so when
 * the node is restarted on the same attempt (a crash mid-run) completed steps
 * return the recorded value without executing again. A node splits expensive
 * work into steps — "snapshot the baseline → LLM call → parse" — and a crash
 * between them neither pays for the LLM twice nor snapshots the baseline over
 * the model's edits.
 * A step's value must be JSON-serializable (pack Set/Map by hand).
 * */
export interface StepOpts<T> {
  /**
   * Whether to record the value (default — yes). false for outcomes that must
   * execute again on resume: e.g. a rate-limited LLM result — recording it
   * would turn "wait out the limit and continue" into a permanent fatal.
   * */
  record?: (value: T) => boolean;
}

export interface StepRunner {
  do<T>(name: string, action: () => Promise<T>, opts?: StepOpts<T>): Promise<T>;
}

export const STEPS_DIR = 'steps';

/**
 * File-backed implementation: runsDir/steps/<scope>-<name>.json, atomic write
 * (tmp+rename — no corrupted file is left behind after a crash). scope
 * distinguishes the state and the attempt number: a deliberate node retry gets
 * fresh steps, while a restart of the same attempt after a crash gets the
 * recorded ones.
 * */
export const createStepRunner = (runsDir: string, scope: string): StepRunner => ({
  async do<T>(name: string, action: () => Promise<T>, opts?: StepOpts<T>): Promise<T> {
    const filePath = join(runsDir, STEPS_DIR, `${scope}-${name}.json`);

    try {
      return (JSON.parse(await readFile(filePath, 'utf-8')) as { value: T }).value;
    } catch {
      // No record — the step runs for the first time (or was deliberately not recorded).
    }

    const value = await action();

    if (opts?.record?.(value) ?? true) {
      const tmpPath = `${filePath}.tmp`;

      await mkdir(join(runsDir, STEPS_DIR), { recursive: true });
      await writeFile(tmpPath, JSON.stringify({ value }), 'utf-8');
      await rename(tmpPath, filePath);
    }

    return value;
  },
});

/**
 * Direct execution without recording — the default for node unit tests and
 * calls outside the engine: `const step = opts.step ?? directStepRunner`.
 * */
export const directStepRunner: StepRunner = {
  do: (name, action) => action(),
};
