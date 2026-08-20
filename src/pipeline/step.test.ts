import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStepRunner, directStepRunner } from './step.js';

describe('createStepRunner', () => {
  const makeRunsDir = (): Promise<string> => mkdtemp(join(tmpdir(), 'step-runner-'));

  it('first call executes the step, a repeat within the same attempt returns the record', async () => {
    const runsDir = await makeRunsDir();
    const action = vi.fn().mockResolvedValue({ costUsd: 2.1 });

    const first = await createStepRunner(runsDir, 'FIX-a1-r0').do('invoke', action);
    // A new runner with the same scope — models a node restart after a crash.
    const second = await createStepRunner(runsDir, 'FIX-a1-r0').do('invoke', action);

    expect(action).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ costUsd: 2.1 });
    expect(second).toEqual({ costUsd: 2.1 });
  });

  it('a different scope (new attempt) executes the step again', async () => {
    const runsDir = await makeRunsDir();
    const action = vi.fn().mockResolvedValue('value');

    await createStepRunner(runsDir, 'FIX-a1-r0').do('invoke', action);
    await createStepRunner(runsDir, 'FIX-a2-r0').do('invoke', action);

    expect(action).toHaveBeenCalledTimes(2);
  });

  it('record: false — the value is not recorded, a repeat executes again', async () => {
    const runsDir = await makeRunsDir();
    const action = vi
      .fn()
      .mockResolvedValueOnce({ rateLimited: true })
      .mockResolvedValueOnce({ rateLimited: false });
    const record = (value: { rateLimited: boolean }): boolean => !value.rateLimited;

    const first = await createStepRunner(runsDir, 'FIX-a1-r0').do('invoke', action, { record });
    const second = await createStepRunner(runsDir, 'FIX-a1-r0').do('invoke', action, { record });
    const third = await createStepRunner(runsDir, 'FIX-a1-r0').do('invoke', action, { record });

    expect(first).toEqual({ rateLimited: true });
    expect(second).toEqual({ rateLimited: false });
    // The second result passed the predicate and was recorded — the third call reads the record.
    expect(third).toEqual({ rateLimited: false });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('directStepRunner always executes (no recording)', async () => {
    const action = vi.fn().mockResolvedValue(1);

    await directStepRunner.do('x', action);
    await directStepRunner.do('x', action);

    expect(action).toHaveBeenCalledTimes(2);
  });
});
