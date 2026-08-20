import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { renderTemplate } from './promptTemplate.js';

describe('renderTemplate', () => {
  const makePromptsRoot = async (template: string): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'prompt-template-'));

    await writeFile(join(root, 'sample.md'), template, 'utf-8');

    return root;
  };

  it('substitutes variables by {{key}}', async () => {
    const root = await makePromptsRoot('Case {{caseId}}, attempt {{attempt}}.');

    const rendered = await renderTemplate(root, 'sample', { caseId: '80316', attempt: '2' });

    expect(rendered).toBe('Case 80316, attempt 2.');
  });

  it('does not interpret the special sequences $`, $&, $1 in the value', async () => {
    const root = await makePromptsRoot('PROMPT START.\n\n{{writeZones}}\n\nEND.');
    const zones = '- `packages/endpoints/src/**` (only `.mock.ts$`) — $& and $1 and $` REST mocks';

    const rendered = await renderTemplate(root, 'sample', { writeZones: zones });

    expect(rendered).toBe(`PROMPT START.\n\n${zones}\n\nEND.`);
  });
});
