import type { SpawnFn } from './spawnCli.js';
import { runCli } from './spawnCli.js';

import type { LlmInvocation, LlmProvider, LlmResult } from './types.js';

/**
 * Adapter over the headless Claude Code CLI (`claude -p`). Works via
 * subscription — no API key needed. All CLI flags are gathered here so that
 * drift between `claude` versions can be fixed in a single place.
 * */

/**
 * Defaults for translating the neutral mode into Claude tool allowlists —
 * overridden by the invocation's permissions (LlmPermissions).
 * Bash is always forbidden: running tests, git and lint belong to the harness.
 * */
const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob'];
const ALWAYS_DISALLOWED = ['Bash', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit'];

interface ClaudeEnvelope {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  api_error_status?: number | null;
  result?: string;
  session_id?: string;
  total_cost_usd?: number;
  num_turns?: number;
}

const isRateLimited = (envelope: ClaudeEnvelope | undefined): boolean =>
  envelope?.api_error_status === 429 ||
  /hit your session limit|rate limit/i.test(envelope?.result ?? '');

export const buildClaudeArgs = (invocation: LlmInvocation): string[] => {
  const args = ['-p', '--output-format', 'json'];

  if (invocation.maxTurns !== undefined) {
    args.push('--max-turns', String(invocation.maxTurns));
  }

  if (invocation.model) {
    args.push('--model', invocation.model);
  }

  if (invocation.resumeSessionId) {
    args.push('--resume', invocation.resumeSessionId);
  }

  if (invocation.effort) {
    args.push('--effort', invocation.effort);
  }

  const readOnly = invocation.permissions?.readOnlyTools ?? READ_ONLY_TOOLS;
  const write = invocation.permissions?.writeTools ?? [...readOnly, 'Edit', 'Write'];
  const denied = invocation.permissions?.deniedTools ?? ALWAYS_DISALLOWED;
  const writeRoots = invocation.permissions?.writeRoots ?? [];

  // writeRoots is a preventive turnstile (the policy-approvals idea): writing
  // tools are allowed via path-scoped specifiers `Edit(root/**)`, and anything
  // outside the zones is rejected BEFORE execution — the model sees the refusal
  // on the same turn and does not waste turns on edits the harness would later
  // revert. acceptEdits is deliberately NOT passed here: it would auto-approve
  // out-of-zone requests too. Fine-grained policy inside the zones ("extend the
  // mock freely, touch the product code only for test ids") cannot be expressed
  // in the CLI — the harness git guards remain the second line of defense.
  const scopeWriteTools = (tools: string[]): string[] =>
    tools.flatMap((tool) =>
      readOnly.includes(tool) ? [tool] : writeRoots.map((root) => `${tool}(${root}/**)`)
    );

  const scoped = invocation.mode === 'write' && writeRoots.length > 0;
  const writeAllowed = scoped ? scopeWriteTools(write) : write;
  const allowed = invocation.mode === 'write' ? writeAllowed : readOnly;
  const disallowed =
    invocation.mode === 'write'
      ? denied
      : [...denied, ...write.filter((tool) => !readOnly.includes(tool))];

  args.push('--allowedTools', allowed.join(','));
  args.push('--disallowedTools', disallowed.join(','));

  if (invocation.mode === 'write' && !scoped) {
    args.push('--permission-mode', 'acceptEdits');
  }

  // Do not pick up MCP servers from the repository's .mcp.json: external
  // integrations belong to the deterministic states of the harness, not to
  // the model — runs must stay hermetic.
  args.push('--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}');

  // Environment isolation. The benefit is not prefix size (measured: a cold
  // call does not get cheaper — dynamic sections move into the first message),
  // but:
  // - no user-scope settings → personal skills/plugins/hooks/CLAUDE.md and the
  //   user's model default do not leak into the node's session (project scope
  //   stays: the repository CLAUDE.md is useful context for ANALYZE/GENERATE);
  // - the skill listing is suppressed entirely (node prompts are self-contained);
  // - cwd/env/git status move out of the system prompt into the first message —
  //   otherwise every file edit during FIX invalidates the cache prefix on each
  //   of the 20–50 inner turns (cache_creation spikes up to 473k were measured).
  // --bare is not an option: it strictly requires ANTHROPIC_API_KEY,
  // while the agent works via subscription (OAuth).
  if (invocation.isolated) {
    args.push(
      '--setting-sources',
      'project',
      '--disable-slash-commands',
      '--exclude-dynamic-system-prompt-sections'
    );
  }

  return args;
};

export const invokeClaude = async (
  invocation: LlmInvocation,
  spawnFn?: SpawnFn
): Promise<LlmResult> => {
  const run = await runCli(
    {
      command: 'claude',
      args: buildClaudeArgs(invocation),
      stdin: invocation.prompt,
      timeoutMs: invocation.timeoutMs,
      cwd: invocation.cwd,
    },
    spawnFn
  );

  if (run.spawnError) {
    return {
      provider: 'claude',
      resultText: '',
      isError: true,
      timedOut: run.timedOut,
      rateLimited: false,
      stderr: `${run.stderr}\n${run.spawnError}`.trim(),
      exitCode: null,
    };
  }

  let envelope: ClaudeEnvelope | undefined;

  try {
    envelope = JSON.parse(run.stdout) as ClaudeEnvelope;
  } catch {
    // stdout is not JSON — return it as is, the caller decides what to do.
  }

  return {
    provider: 'claude',
    sessionId: envelope?.session_id,
    resultText: envelope?.result ?? run.stdout,
    isError: run.timedOut || run.exitCode !== 0 || envelope?.is_error === true || !envelope,
    errorSubtype: envelope?.subtype !== 'success' ? envelope?.subtype : undefined,
    timedOut: run.timedOut,
    rateLimited: isRateLimited(envelope),
    costUsd: envelope?.total_cost_usd,
    numTurns: envelope?.num_turns,
    raw: envelope,
    stderr: run.stderr,
    exitCode: run.exitCode,
  };
};

/**
 * true = the limit has recovered. Any other probe error also counts as
 * "recovered": waiting longer is pointless — let the main call retry and
 * surface the real error.
 * */
const probeClaude = async (cwd: string): Promise<boolean> => {
  const result = await invokeClaude({
    prompt: 'Answer with one word: ok',
    mode: 'read-only',
    maxTurns: 1,
    timeoutMs: 2 * 60 * 1000,
    cwd,
  });

  return !result.rateLimited;
};

/**
 * cwd is the working directory of CLI probes (node invocations carry their own
 * cwd in the invocation): the application sets it — the core has no notion of
 * a repository root.
 * */
export const createClaudeProvider = (opts: { cwd: string }): LlmProvider => ({
  name: 'claude',
  invoke: invokeClaude,
  probe: () => probeClaude(opts.cwd),
});
