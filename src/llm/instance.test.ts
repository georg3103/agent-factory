import { buildCodexArgs } from './codexProvider.js';
import { FakeChild, makeFakeSpawn } from './fakeSpawn.js';
import { Claude, Codex } from './instance.js';

const envelope = JSON.stringify({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'ok',
  session_id: 's-1',
});

describe('LLM instances (Claude/Codex)', () => {
  it('label: provider:model, without model — the bare provider name', () => {
    expect(new Claude({ model: 'sonnet', cwd: '/repo' }).label).toBe('claude:sonnet');
    expect(new Codex({ model: 'gpt-5.1-codex', cwd: '/repo' }).label).toBe('codex:gpt-5.1-codex');
    expect(new Claude({ cwd: '/repo' }).label).toBe('claude');
    expect(new Claude({ model: 'sonnet', cwd: '/repo' }).provider).toBe('claude');
  });

  it('invoke splices the instance model and permissions into CLI args', async () => {
    const child = new FakeChild();
    const { spawnFn, command, args } = makeFakeSpawn(child);
    const claude = new Claude({
      model: 'sonnet',
      permissions: { deniedTools: ['Bash', 'Task'] },
      cwd: '/repo',
      spawnFn,
    });

    const resultPromise = claude.invoke({
      prompt: 'do it',
      mode: 'write',
      timeoutMs: 1_000,
      cwd: '/repo',
    });

    child.stdout.emit('data', Buffer.from(envelope));
    child.emit('close', 0);

    const result = await resultPromise;

    expect(command()).toBe('claude');
    expect(args().join(' ')).toContain('--model sonnet');
    expect(args().join(' ')).toContain('--disallowedTools Bash,Task');
    expect(result.provider).toBe('claude');
    expect(result.isError).toBe(false);
  });

  it('instance isolated translates via the claude adapter into isolation flags', async () => {
    const child = new FakeChild();
    const { spawnFn, args } = makeFakeSpawn(child);
    const claude = new Claude({ model: 'sonnet', isolated: true, cwd: '/repo', spawnFn });

    const resultPromise = claude.invoke({
      prompt: 'do it',
      mode: 'read-only',
      timeoutMs: 1_000,
      cwd: '/repo',
    });

    child.stdout.emit('data', Buffer.from(envelope));
    child.emit('close', 0);
    await resultPromise;

    expect(args().join(' ')).toContain('--setting-sources project');
    expect(args()).toContain('--disable-slash-commands');
    expect(args()).toContain('--exclude-dynamic-system-prompt-sections');
  });

  it('instance effort translates via the codex adapter into model_reasoning_effort', () => {
    const codexArgs = buildCodexArgs({
      prompt: 'p',
      mode: 'read-only',
      effort: 'high',
      timeoutMs: 1_000,
      cwd: '/repo',
    });

    expect(codexArgs.join(' ')).toContain('--config model_reasoning_effort="high"');
  });
});
