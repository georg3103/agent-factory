import { buildCodexArgs, invokeCodex, parseCodexEvents } from './codexProvider.js';
import { FakeChild, makeFakeSpawn } from './fakeSpawn.js';

import type { LlmInvocation } from './types.js';

const baseInvocation: LlmInvocation = {
  prompt: 'analyze the case',
  mode: 'read-only',
  timeoutMs: 5_000,
  cwd: '/repo',
};

const jsonl = (events: unknown[]): string =>
  events.map((event) => JSON.stringify(event)).join('\n');

const happyEvents = [
  { type: 'thread.started', thread_id: 'thread-7' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { type: 'reasoning', text: 'thinking…' } },
  {
    type: 'item.completed',
    item: { type: 'agent_message', text: 'Done.\n```json\n{"a":1}\n```' },
  },
  { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } },
];

describe('buildCodexArgs', () => {
  it('read-only: exec + sandbox read-only + JSONL + stdin prompt', () => {
    const args = buildCodexArgs(baseInvocation);

    expect(args[0]).toBe('exec');
    expect(args.join(' ')).toContain('--json');
    expect(args.join(' ')).toContain('--sandbox read-only');
    expect(args.join(' ')).toContain('--skip-git-repo-check');
    expect(args[args.length - 1]).toBe('-');
    expect(args.join(' ')).not.toContain('resume');
    expect(args.join(' ')).not.toContain('--model');
  });

  it('write: sandbox workspace-write', () => {
    expect(buildCodexArgs({ ...baseInvocation, mode: 'write' }).join(' ')).toContain(
      '--sandbox workspace-write'
    );
  });

  it('permissions.writeRoots: writable_roots only in write, paths resolved from cwd', () => {
    const permissions = { writeRoots: ['packages/app/tests'] };

    const write = buildCodexArgs({ ...baseInvocation, mode: 'write', permissions });
    const readOnly = buildCodexArgs({ ...baseInvocation, permissions });

    expect(write.join(' ')).toContain(
      `--config sandbox_workspace_write.writable_roots=["/repo/packages/app/tests"]`
    );
    expect(readOnly.join(' ')).not.toContain('writable_roots');
  });

  it('resume is the exec resume <id> subcommand, model is a flag', () => {
    const args = buildCodexArgs({
      ...baseInvocation,
      resumeSessionId: 'thread-7',
      model: 'gpt-5.1-codex',
    });

    expect(args.slice(0, 3)).toEqual(['exec', 'resume', 'thread-7']);
    expect(args.join(' ')).toContain('--model gpt-5.1-codex');
  });
});

describe('parseCodexEvents', () => {
  it('session id from thread.started, the answer is the last agent_message', () => {
    const parsed = parseCodexEvents(jsonl(happyEvents));

    expect(parsed.sessionId).toBe('thread-7');
    expect(parsed.resultText).toContain('"a":1');
    expect(parsed.failed).toBe(false);
    expect(parsed.events).toHaveLength(happyEvents.length);
  });

  it('non-JSON lines (banners) are skipped without errors', () => {
    const stdout = `OpenAI Codex v0.99\n${jsonl(happyEvents)}\ndone`;

    expect(parseCodexEvents(stdout).sessionId).toBe('thread-7');
  });

  it('turn.failed → failed + errorSubtype', () => {
    const parsed = parseCodexEvents(
      jsonl([
        { type: 'thread.started', thread_id: 't' },
        { type: 'turn.failed', error: { message: 'model exploded' } },
      ])
    );

    expect(parsed.failed).toBe(true);
    expect(parsed.errorSubtype).toBe('turn.failed');
    expect(parsed.resultText).toBe('model exploded');
    expect(parsed.rateLimited).toBe(false);
  });

  it('subscription limit in an error event → rateLimited', () => {
    const parsed = parseCodexEvents(
      jsonl([{ type: 'error', message: "You've hit your usage limit. Try again later." }])
    );

    expect(parsed.failed).toBe(true);
    expect(parsed.rateLimited).toBe(true);
  });
});

describe('invokeCodex', () => {
  it('happy path: provider=codex, sessionId, answer, events in raw', async () => {
    const child = new FakeChild();
    const { spawnFn, command } = makeFakeSpawn(child);
    const resultPromise = invokeCodex(baseInvocation, spawnFn);

    child.stdout.emit('data', Buffer.from(jsonl(happyEvents)));
    child.emit('close', 0);

    const result = await resultPromise;

    expect(command()).toBe('codex');
    expect(child.stdinData).toBe('analyze the case');
    expect(result.provider).toBe('codex');
    expect(result.isError).toBe(false);
    expect(result.sessionId).toBe('thread-7');
    expect(result.resultText).toContain('"a":1');
    expect(Array.isArray(result.raw)).toBe(true);
  });

  it('empty stdout (no events at all) is an error', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const resultPromise = invokeCodex(baseInvocation, spawnFn);

    child.emit('close', 0);

    const result = await resultPromise;

    expect(result.isError).toBe(true);
  });

  it('rate limit in stderr without events → rateLimited', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const resultPromise = invokeCodex(baseInvocation, spawnFn);

    child.stderr.emit('data', Buffer.from('ERROR: 429 Too Many Requests'));
    child.emit('close', 1);

    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.rateLimited).toBe(true);
  });

  it('timeout kills the process with SIGKILL', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);

    const result = await invokeCodex({ ...baseInvocation, timeoutMs: 10 }, spawnFn);

    expect(result.timedOut).toBe(true);
    expect(result.isError).toBe(true);
    expect(child.killedWith).toBe('SIGKILL');
  });

  it('spawn error (codex not installed) does not reject the promise', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const resultPromise = invokeCodex(baseInvocation, spawnFn);

    child.emit('error', new Error('spawn codex ENOENT'));

    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.stderr).toContain('ENOENT');
  });
});
