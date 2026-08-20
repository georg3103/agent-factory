import { isValidModelSpec, parseModelSpec } from './modelSpec.js';

describe('parseModelSpec', () => {
  it('bare spec — default provider', () => {
    expect(parseModelSpec('opus')).toEqual({ provider: 'claude', model: 'opus' });
    expect(parseModelSpec('opus', 'codex')).toEqual({ provider: 'codex', model: 'opus' });
  });

  it('prefix selects the provider', () => {
    expect(parseModelSpec('codex:gpt-5.1-codex')).toEqual({
      provider: 'codex',
      model: 'gpt-5.1-codex',
    });
    expect(parseModelSpec('claude:sonnet', 'codex')).toEqual({
      provider: 'claude',
      model: 'sonnet',
    });
  });

  it('empty spec — only the default provider, model is the CLI default', () => {
    expect(parseModelSpec(undefined)).toEqual({ provider: 'claude' });
    expect(parseModelSpec('codex:')).toEqual({ provider: 'codex', model: undefined });
  });

  it('unknown prefix — error listing the known providers', () => {
    expect(() => parseModelSpec('gemini:pro')).toThrow('Known providers: claude, codex');
  });

  it('isValidModelSpec for the strict config schema', () => {
    expect(isValidModelSpec('opus')).toBe(true);
    expect(isValidModelSpec('codex:gpt-5.1-codex')).toBe(true);
    expect(isValidModelSpec('gemini:pro')).toBe(false);
  });
});
