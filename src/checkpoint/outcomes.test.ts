import { appendFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createOutcomeJournal, OUTCOMES_FILE } from './outcomes.js';

describe('createOutcomeJournal', () => {
  const makeRunsDir = (): Promise<string> => mkdtemp(join(tmpdir(), 'outcomes-'));

  it('append/find: a record is found by (seq, state)', async () => {
    const journal = createOutcomeJournal(await makeRunsDir());
    const record = {
      seq: 3,
      state: 'GENERATE',
      event: { type: 'ok' as const, provides: { files: ['a.ts'] } },
      ts: '2026-08-17T00:00:00.000Z',
    };

    await journal.append(record);

    expect(await journal.find(3, 'GENERATE')).toEqual(record);
    expect(await journal.find(3, 'ANALYZE')).toBeUndefined();
    expect(await journal.find(4, 'GENERATE')).toBeUndefined();
  });

  it('without a journal file, find returns undefined (old runs)', async () => {
    const journal = createOutcomeJournal(await makeRunsDir());

    expect(await journal.find(0, 'ANALYZE')).toBeUndefined();
  });

  it('a last line truncated by a crash does not break reading intact records', async () => {
    const runsDir = await makeRunsDir();
    const journal = createOutcomeJournal(runsDir);

    await journal.append({ seq: 0, state: 'A', event: { type: 'ok' }, ts: 't' });
    await appendFile(join(runsDir, OUTCOMES_FILE), '{"seq":1,"state":"B","ev', 'utf-8');

    expect(await journal.find(0, 'A')).toEqual({
      seq: 0,
      state: 'A',
      event: { type: 'ok' },
      ts: 't',
    });
    expect(await journal.find(1, 'B')).toBeUndefined();
  });
});
