import { z } from 'zod';

import { writeArtifact, writeJsonArtifact } from '../artifacts.js';
import { waitForLimitReset } from '../lib/limitWait.js';
import type { LlmInstance, LlmInstanceCall } from './instance.js';

import type { RunContextCore } from '../fsm/types.js';
import type { LlmResult } from './types.js';

/**
 * Shared settings schema for LLM nodes: waitLimit — on a subscription limit,
 * wait for the limit to reset (probe every 10 minutes, up to 6 hours) and
 * retry the call instead of failing. Set via a CLI flag, node opts in the
 * pipeline, or config.
 * */
export const llmSettingsSchema = z.object({ waitLimit: z.boolean() }).partial().strict();

export type LlmSettings = z.infer<typeof llmSettingsSchema>;

/**
 * Session fields of the run context: an LLM session belongs to the provider
 * that created it — resume is only possible within that provider.
 * */
export interface LlmSessionRef {
  llmSessionId?: string;
  llmProvider?: string;
}

/**
 * An LLM node request in harness terms: the model and permissions belong to
 * the node's LLM instance (deps.llm) — only what changes from call to call
 * lives here.
 * */
export interface LlmCall {
  prompt: string;
  mode: 'read-only' | 'write';
  /**
   * true — continue the session from the context. Resume is only possible
   * within the session's provider: on a provider switch it is dropped;
   * prompts are self-contained.
   * */
  resume?: boolean;
  maxTurns?: number;
  timeoutMs: number;
  cwd: string;
}

export interface InvokeDeps {
  /**
   * The node's LLM instance (tool+model+permissions) — injected by node
   * factories (`createAnalyzeNode(claudeOpus)`).
   * */
  llm: LlmInstance;
  /**
   * The node's resolved waitLimit (opts.settings.waitLimit).
   * */
  waitLimit?: boolean;
  /**
   * Call override for tests (bypassing the instance).
   * */
  invoke?: (invocation: LlmInstanceCall) => Promise<LlmResult>;
  waitForReset?: () => Promise<boolean>;
}

/**
 * How many consecutive limit-reset waits a single call gets: a safeguard
 * against an infinite loop when the provider throttles the call silently
 * (see isPostLimitStall).
 * */
const MAX_LIMIT_WAITS = 3;

/**
 * A "silent stall" after a limit reset: the probe is cheap and passes, but the
 * real call (a large prompt, dozens of turns) is still being throttled by the
 * provider — the CLI silently retries internally and runs into the timeout
 * with empty stdout/stderr. Effectively it is still the limit, not a node
 * error: keep waiting without burning the node's retries. Only after at least
 * one wait, though — outside a limit an empty timeout means a genuine hang and
 * must not be swallowed.
 * */
const isPostLimitStall = (result: LlmResult, limitWaits: number): boolean =>
  limitWaits > 0 &&
  limitWaits < MAX_LIMIT_WAITS &&
  result.isError &&
  result.timedOut &&
  !result.resultText.trim() &&
  !result.stderr.trim();

/**
 * An LLM call with artifact recording (prompt + full response) before/after.
 * The call is delegated to the node's LLM instance (deps.llm — model,
 * permissions and effort live there). On session loss (--resume did not
 * work) — one retry without resume: prompts are self-contained.
 * On a subscription limit with waitLimit — wait for the limit to reset
 * (probing the failed call's provider) and repeat the same call with the
 * same resume.
 * */
export const invokeWithArtifacts = async (
  ctx: RunContextCore & LlmSessionRef,
  stage: string,
  call: LlmCall,
  deps: InvokeDeps
): Promise<LlmResult> => {
  const { llm } = deps;
  const invoke = deps.invoke ?? ((invocation: LlmInstanceCall) => llm.invoke(invocation));
  const waitForReset =
    deps.waitForReset ??
    (() =>
      waitForLimitReset({
        // Provider limits are independent — probe the failed call's instance.
        probe: () => llm.probe(),
        // CLI tool: limit-wait progress is shown to the user in the terminal
         
        log: (line) => console.log(`[${stage}] ${line}`),
      }));

  // Session affinity: a session belongs to the provider that created it.
  const resumeSessionId =
    call.resume && ctx.llmSessionId && ctx.llmProvider === llm.provider
      ? ctx.llmSessionId
      : undefined;

  const invocation: LlmInstanceCall = {
    prompt: call.prompt,
    mode: call.mode,
    resumeSessionId,
    maxTurns: call.maxTurns,
    timeoutMs: call.timeoutMs,
    cwd: call.cwd,
  };

  await writeArtifact(ctx.runsDir, `${stage}.prompt.md`, invocation.prompt);

  let result = await invoke(invocation);

  const sessionLost =
    result.isError &&
    !result.rateLimited &&
    invocation.resumeSessionId &&
    /session|resume|conversation|thread/i.test(`${result.stderr}\n${result.resultText}`);

  if (sessionLost) {
    result = await invoke({ ...invocation, resumeSessionId: undefined });
  }

  let limitWaits = 0;

  while ((result.rateLimited || isPostLimitStall(result, limitWaits)) && deps.waitLimit) {
    // Waiting for the limit to reset is sequential by definition
     
    const restored = await waitForReset();

    if (!restored) {
      break;
    }

    limitWaits += 1;
    // The call may only be retried after the limit has reset
     
    result = await invoke(invocation);
  }

  await writeJsonArtifact(ctx.runsDir, `${stage}.response.json`, {
    provider: result.provider,
    model: llm.model,
    label: llm.label,
    isError: result.isError,
    timedOut: result.timedOut,
    exitCode: result.exitCode,
    sessionId: result.sessionId,
    costUsd: result.costUsd,
    numTurns: result.numTurns,
    limitWaits: limitWaits || undefined,
    stderr: result.stderr,
    raw: result.raw ?? result.resultText,
  });

  return result;
};
