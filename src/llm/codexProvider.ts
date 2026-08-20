import { resolve } from 'node:path';

import type { SpawnFn } from './spawnCli.js';
import { runCli } from './spawnCli.js';

import type { LlmInvocation, LlmProvider, LlmResult } from './types.js';

/**
 * Adapter over the OpenAI Codex CLI (`codex exec`). Works via ChatGPT
 * subscription sign-in (`codex login`) — no API key needed.
 * Differences from claude that the adapter hides:
 * - the output is a stream of JSONL events (`--json`), not a single envelope;
 * - the session id arrives in the thread.started event (thread_id);
 * - instead of per-tool allowlists there are sandbox modes (read-only /
 * workspace-write); the deterministic git guard of the harness is shared
 * across providers and remains the main safety net;
 * - there is no --max-turns equivalent — maxTurns is ignored;
 * - isolated is a no-op: codex has no equivalents of setting-sources/
 * disable-slash-commands, and it reads AGENTS.md on its own with no off switch.
 * */

interface CodexEvent {
  type?: string;
  thread_id?: string;
  item?: { type?: string; text?: string };
  error?: { message?: string } | string;
  message?: string;
  usage?: unknown;
}

export const buildCodexArgs = (invocation: LlmInvocation): string[] => {
  // resume is a subcommand of exec: `codex exec resume <id> …`; in both cases
  // the prompt is read from stdin via the positional `-`.
  const args = invocation.resumeSessionId
    ? ['exec', 'resume', invocation.resumeSessionId]
    : ['exec'];

  args.push('--json', '--color', 'never', '--skip-git-repo-check');
  args.push('--sandbox', invocation.mode === 'write' ? 'workspace-write' : 'read-only');

  // writable_roots are ADDITIONAL write roots (cwd stays writable): the codex
  // sandbox cannot narrow writes down to a subdirectory, so the harness git
  // guards are the main safety net. The `--config key=value` format is
  // sensitive to the CLI version.
  const writeRoots = invocation.permissions?.writeRoots;

  if (invocation.mode === 'write' && writeRoots?.length) {
    const roots = writeRoots.map((root) => resolve(invocation.cwd, root));

    args.push('--config', `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`);
  }

  if (invocation.model) {
    args.push('--model', invocation.model);
  }

  if (invocation.effort) {
    args.push('--config', `model_reasoning_effort="${invocation.effort}"`);
  }

  args.push('-');

  return args;
};

const eventErrorText = (event: CodexEvent): string =>
  typeof event.error === 'string' ? event.error : event.error?.message ?? event.message ?? '';

const isRateLimitText = (text: string): boolean =>
  /usage limit|rate limit|429|too many requests/i.test(text);

interface ParsedEvents {
  sessionId?: string;
  resultText: string;
  failed: boolean;
  errorSubtype?: string;
  rateLimited: boolean;
  events: CodexEvent[];
}

/**
 * Folds the JSONL stream into an outcome: the last agent_message is the model's
 * answer, turn.failed / error means failure. Unparsable lines (banners,
 * progress) are skipped silently — the contract covers JSON lines only.
 * */
export const parseCodexEvents = (stdout: string): ParsedEvents => {
  const events: CodexEvent[] = [];
  let sessionId: string | undefined;
  let resultText = '';
  let failed = false;
  let errorSubtype: string | undefined;
  let rateLimited = false;

  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();

    if (!trimmed.startsWith('{')) {
      continue;
    }

    let event: CodexEvent;

    try {
      event = JSON.parse(trimmed) as CodexEvent;
    } catch {
      continue;
    }

    events.push(event);

    if (event.type === 'thread.started' && event.thread_id) {
      sessionId = event.thread_id;
    }

    if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      resultText = event.item.text ?? resultText;
    }

    if (event.type === 'turn.failed' || event.type === 'error') {
      failed = true;
      errorSubtype = event.type;

      const text = eventErrorText(event);

      if (isRateLimitText(text)) {
        rateLimited = true;
      }

      if (text && !resultText) {
        resultText = text;
      }
    }
  }

  return { sessionId, resultText, failed, errorSubtype, rateLimited, events };
};

export const invokeCodex = async (
  invocation: LlmInvocation,
  spawnFn?: SpawnFn
): Promise<LlmResult> => {
  const run = await runCli(
    {
      command: 'codex',
      args: buildCodexArgs(invocation),
      stdin: invocation.prompt,
      timeoutMs: invocation.timeoutMs,
      cwd: invocation.cwd,
    },
    spawnFn
  );

  if (run.spawnError) {
    return {
      provider: 'codex',
      resultText: '',
      isError: true,
      timedOut: run.timedOut,
      rateLimited: false,
      stderr: `${run.stderr}\n${run.spawnError}`.trim(),
      exitCode: null,
    };
  }

  const parsed = parseCodexEvents(run.stdout);
  // The subscription limit may also arrive without a formal error event —
  // as a line in stderr (e.g. when refused before the thread even starts).
  const rateLimited = parsed.rateLimited || isRateLimitText(run.stderr);

  return {
    provider: 'codex',
    sessionId: parsed.sessionId,
    resultText: parsed.resultText,
    isError: run.timedOut || run.exitCode !== 0 || parsed.failed || !parsed.events.length,
    errorSubtype: parsed.errorSubtype,
    timedOut: run.timedOut,
    rateLimited,
    raw: parsed.events,
    stderr: run.stderr,
    exitCode: run.exitCode,
  };
};

const probeCodex = async (cwd: string): Promise<boolean> => {
  const result = await invokeCodex({
    prompt: 'Answer with one word: ok',
    mode: 'read-only',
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
export const createCodexProvider = (opts: { cwd: string }): LlmProvider => ({
  name: 'codex',
  invoke: invokeCodex,
  probe: () => probeCodex(opts.cwd),
});
