import { buildClaudeArgs, invokeClaude } from './claudeProvider.js';
import { FakeChild, makeFakeSpawn } from './fakeSpawn.js';

import type { LlmInvocation } from './types.js';

const baseInvocation: LlmInvocation = {
  prompt: 'analyze the case',
  mode: 'read-only',
  maxTurns: 30,
  timeoutMs: 5_000,
  cwd: '/repo',
};

const envelope = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'Done.\n```json\n{"verdict":"ok"}\n```',
  session_id: 'session-42',
  total_cost_usd: 0.31,
  num_turns: 7,
};

describe('buildClaudeArgs', () => {
  it('read-only: read tools only, no permission-mode, MCP isolated', () => {
    const args = buildClaudeArgs(baseInvocation);

    expect(args).toContain('-p');
    expect(args.join(' ')).toContain('--output-format json');
    expect(args.join(' ')).toContain('--allowedTools Read,Grep,Glob');
    expect(args.join(' ')).toContain(
      '--disallowedTools Bash,WebFetch,WebSearch,Task,NotebookEdit,Edit,Write'
    );
    expect(args.join(' ')).toContain('--max-turns 30');
    expect(args).toContain('--strict-mcp-config');
    expect(args.join(' ')).not.toContain('--permission-mode');
    expect(args.join(' ')).not.toContain('--resume');
  });

  it('write: Edit/Write allowed, Bash forbidden, acceptEdits enabled', () => {
    const args = buildClaudeArgs({ ...baseInvocation, mode: 'write' });

    expect(args.join(' ')).toContain('--allowedTools Read,Grep,Glob,Edit,Write');
    expect(args.join(' ')).toContain('--disallowedTools Bash,WebFetch,WebSearch,Task,NotebookEdit');
    expect(args.join(' ')).toContain('--permission-mode acceptEdits');
  });

  it('permissions: custom tool lists override the defaults in both modes', () => {
    const permissions = {
      readOnlyTools: ['Read'],
      writeTools: ['Read', 'Edit'],
      deniedTools: ['Bash', 'Task'],
    };

    const readOnly = buildClaudeArgs({ ...baseInvocation, permissions });
    const write = buildClaudeArgs({ ...baseInvocation, mode: 'write', permissions });

    expect(readOnly.join(' ')).toContain('--allowedTools Read');
    expect(readOnly.join(' ')).toContain('--disallowedTools Bash,Task,Edit');
    expect(write.join(' ')).toContain('--allowedTools Read,Edit');
    expect(write.join(' ')).toContain('--disallowedTools Bash,Task');
  });

  it('permissions: custom readOnlyTools without writeTools — write is derived from it', () => {
    const args = buildClaudeArgs({
      ...baseInvocation,
      mode: 'write',
      permissions: { readOnlyTools: ['Read', 'Glob'] },
    });

    expect(args.join(' ')).toContain('--allowedTools Read,Glob,Edit,Write');
  });

  it('writeRoots: writing tools are scoped to the zones, acceptEdits is not passed', () => {
    const args = buildClaudeArgs({
      ...baseInvocation,
      mode: 'write',
      permissions: { writeRoots: ['packages/app/tests', 'packages/app/mocks'] },
    });

    expect(args.join(' ')).toContain(
      '--allowedTools Read,Grep,Glob,Edit(packages/app/tests/**),Edit(packages/app/mocks/**),Write(packages/app/tests/**),Write(packages/app/mocks/**)'
    );
    // acceptEdits would auto-approve out-of-zone edits too — absent when scoping.
    expect(args.join(' ')).not.toContain('--permission-mode');
  });

  it('writeRoots have no effect in read-only mode; write without writeRoots works as before', () => {
    const readOnly = buildClaudeArgs({
      ...baseInvocation,
      permissions: { writeRoots: ['packages/app/mocks'] },
    });

    expect(readOnly.join(' ')).toContain('--allowedTools Read,Grep,Glob');

    const write = buildClaudeArgs({ ...baseInvocation, mode: 'write' });

    expect(write.join(' ')).toContain('--allowedTools Read,Grep,Glob,Edit,Write');
    expect(write.join(' ')).toContain('--permission-mode acceptEdits');
  });

  it('resume and model end up in args only when set', () => {
    expect(buildClaudeArgs(baseInvocation).join(' ')).not.toContain('--model');

    const args = buildClaudeArgs({
      ...baseInvocation,
      resumeSessionId: 'session-42',
      model: 'sonnet',
    });

    expect(args.join(' ')).toContain('--resume session-42');
    expect(args.join(' ')).toContain('--model sonnet');
  });

  it('isolated: three environment-isolation flags; without isolated — none', () => {
    const plain = buildClaudeArgs(baseInvocation).join(' ');

    expect(plain).not.toContain('--setting-sources');
    expect(plain).not.toContain('--disable-slash-commands');
    expect(plain).not.toContain('--exclude-dynamic-system-prompt-sections');

    const isolated = buildClaudeArgs({ ...baseInvocation, isolated: true });

    expect(isolated.join(' ')).toContain('--setting-sources project');
    expect(isolated).toContain('--disable-slash-commands');
    expect(isolated).toContain('--exclude-dynamic-system-prompt-sections');
  });

  it('effort translates into the --effort flag only when set', () => {
    expect(buildClaudeArgs(baseInvocation).join(' ')).not.toContain('--effort');

    const args = buildClaudeArgs({ ...baseInvocation, effort: 'low' });

    expect(args.join(' ')).toContain('--effort low');
  });
});

describe('invokeClaude', () => {
  it('parses the JSON envelope, prompt goes via stdin, provider=claude', async () => {
    const child = new FakeChild();
    const { spawnFn, command } = makeFakeSpawn(child);
    const resultPromise = invokeClaude(baseInvocation, spawnFn);

    child.stdout.emit('data', Buffer.from(JSON.stringify(envelope)));
    child.emit('close', 0);

    const result = await resultPromise;

    expect(command()).toBe('claude');
    expect(child.stdinData).toBe('analyze the case');
    expect(result.provider).toBe('claude');
    expect(result.isError).toBe(false);
    expect(result.sessionId).toBe('session-42');
    expect(result.resultText).toContain('"verdict":"ok"');
    expect(result.costUsd).toBe(0.31);
    expect(result.numTurns).toBe(7);
  });

  it('non-JSON stdout is flagged as an error, the text is preserved', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const resultPromise = invokeClaude(baseInvocation, spawnFn);

    child.stdout.emit('data', Buffer.from('Segmentation fault'));
    child.emit('close', 0);

    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.resultText).toBe('Segmentation fault');
  });

  it('429 in the envelope → rateLimited', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const resultPromise = invokeClaude(baseInvocation, spawnFn);

    child.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          type: 'result',
          is_error: true,
          api_error_status: 429,
          result: "You've hit your session limit",
        })
      )
    );
    child.emit('close', 1);

    const result = await resultPromise;

    expect(result.rateLimited).toBe(true);
    expect(result.isError).toBe(true);
  });

  it('timeout kills the process with SIGKILL and flags timedOut', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);

    const result = await invokeClaude({ ...baseInvocation, timeoutMs: 10 }, spawnFn);

    expect(result.timedOut).toBe(true);
    expect(result.isError).toBe(true);
    expect(child.killedWith).toBe('SIGKILL');
  });

  it('spawn error (no claude binary) does not reject the promise', async () => {
    const child = new FakeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const resultPromise = invokeClaude(baseInvocation, spawnFn);

    child.emit('error', new Error('spawn claude ENOENT'));

    const result = await resultPromise;

    expect(result.isError).toBe(true);
    expect(result.stderr).toContain('ENOENT');
  });
});
