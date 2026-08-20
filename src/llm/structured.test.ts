import { z } from 'zod';

import { extractJsonBlock, parseStructured } from './structured.js';

describe('extractJsonBlock / parseStructured', () => {
  it('takes the last fenced block', () => {
    const text = 'Draft:\n```json\n{"a":1}\n```\nFinal:\n```json\n{"a":2}\n```';

    expect(extractJsonBlock(text)).toBe('{"a":2}');
  });

  it('returns undefined when there is no block', () => {
    expect(extractJsonBlock('just plain text')).toBeUndefined();
  });

  it('validates against the schema and returns the data', () => {
    const schema = z.object({ verdict: z.string() });
    const parsed = parseStructured(schema, 'Done.\n```json\n{"verdict":"ok"}\n```');

    expect(parsed).toEqual({ ok: true, data: { verdict: 'ok' } });
  });

  it('reports a schema error', () => {
    const schema = z.object({ verdict: z.number() });
    const parsed = parseStructured(schema, '```json\n{"verdict":"ok"}\n```');

    expect(parsed.ok).toBe(false);

    if (!parsed.ok) {
      expect(parsed.error).toContain('Schema validation failed');
    }
  });

  it('reports a missing block and broken JSON', () => {
    const schema = z.object({});

    expect(parseStructured(schema, 'no block here').ok).toBe(false);
    expect(parseStructured(schema, '```json\n{broken\n```').ok).toBe(false);
  });
});
