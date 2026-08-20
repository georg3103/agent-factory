import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AuditEntry } from './types.js';

export const AUDIT_FILE = 'transitions.jsonl';

export const createAuditWriter = (runsDir: string) => {
  const filePath = join(runsDir, AUDIT_FILE);

  return async (entry: AuditEntry): Promise<void> => {
    await appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf-8');
  };
};
