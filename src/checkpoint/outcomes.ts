import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { OutcomeRecord } from '../fsm/types.js';

export const OUTCOMES_FILE = 'outcomes.jsonl';

/**
 * Node outcome journal (see OutcomeRecord): append-only jsonl next to
 * checkpoint.json. The machine writes an ok outcome here BEFORE folding it
 * into the context; resume replays the recorded outcome by (seq, state)
 * instead of re-executing the node. Runs that predate the journal simply
 * find no records — they behave as before.
 * */
export interface OutcomeJournal {
  append(record: OutcomeRecord): Promise<void>;
  find(seq: number, state: string): Promise<OutcomeRecord | undefined>;
}

export const createOutcomeJournal = (runsDir: string): OutcomeJournal => {
  const filePath = join(runsDir, OUTCOMES_FILE);

  return {
    async append(record) {
      await mkdir(runsDir, { recursive: true });
      // One record — one line: appending a small line is atomic in practice,
      // and a last line corrupted by a crash is filtered out by the parser.
      await appendFile(filePath, `${JSON.stringify(record)}\n`, 'utf-8');
    },
    async find(seq, state) {
      let raw: string;

      try {
        raw = await readFile(filePath, 'utf-8');
      } catch {
        return undefined;
      }

      return raw
        .split('\n')
        .filter(Boolean)
        .flatMap((line): OutcomeRecord[] => {
          try {
            return [JSON.parse(line) as OutcomeRecord];
          } catch {
            // A line truncated by a crash — the record never happened.
            return [];
          }
        })
        .find((record) => record.seq === seq && record.state === state);
    },
  };
};
