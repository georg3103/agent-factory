/**
 * Neutral contract of the LLM layer (Strategy pattern).
 * Nodes and the plumbing (invokeWithArtifacts) speak only this language;
 * the flags of concrete CLIs (`claude -p`, `codex exec`) are the concern of
 * the adapters in claudeProvider.ts / codexProvider.ts.
 * */

export type ProviderName = 'claude' | 'codex';

/**
 * The model's "reasoning depth" level. Translated by the adapter: claude —
 * into the --effort flag, codex — into model_reasoning_effort. The union is
 * the intersection of what both CLIs support (claude also knows xhigh/max,
 * codex does not).
 * */
export type LlmEffort = 'low' | 'medium' | 'high';

/**
 * Neutral provider permissions config: what the LLM may do and where it may
 * write. Each adapter translates it into its own terms: claude — into
 * allowedTools/disallowedTools, codex — into sandbox/writable_roots. Unset —
 * the adapter behaves per its built-in defaults (the current hardcode).
 * */
export interface LlmPermissions {
  /**
   * Write roots (paths relative to the invocation cwd) for mode:'write'.
   * claude: writing tools are allowed via path-scoped specifiers
   * (`Edit(root/**)`), an edit outside the zones is rejected by the CLI before
   * execution; codex: additional sandbox roots. Policy INSIDE the zones
   * ("extend the mock freely, touch the product code only for test ids")
   * cannot be expressed by the CLI — the harness's deterministic git guards
   * remain the second line of defense for all providers.
   * */
  writeRoots?: string[];
  /**
   * Tools of the read-only mode; default ['Read', 'Grep', 'Glob'].
   * */
  readOnlyTools?: string[];
  /**
   * Tools of the write mode; default [...readOnlyTools, 'Edit', 'Write'].
   * */
  writeTools?: string[];
  /**
   * Always forbidden; default ['Bash', 'WebFetch', 'WebSearch', 'Task', 'NotebookEdit'].
   * */
  deniedTools?: string[];
}

export interface LlmInvocation {
  /**
   * Full prompt text; always passed via stdin (no ARG_MAX limits).
   * */
  prompt: string;
  /**
   * A capability, not flags: read-only — exploring the repository (ANALYZE),
   * write — editing files (GENERATE/FIX). Each provider maps it to its own:
   * claude — to allowedTools/permission-mode, codex — to the sandbox mode.
   * */
  mode: 'read-only' | 'write';
  /**
   * Model id WITHOUT the provider prefix (the prefix is stripped by
   * parseModelSpec); unset — the CLI's own default.
   * */
  model?: string;
  /**
   * Session id of a previous call of the SAME provider — continues the
   * context. Cross-provider resume is impossible; llmShared drops it.
   * */
  resumeSessionId?: string;
  /**
   * Budget of agent turns. Applied only by claude (--max-turns);
   * codex has no equivalent — ignored.
   * */
  maxTurns?: number;
  timeoutMs: number;
  cwd: string;
  /**
   * Permissions of this call; spliced in by the instance (Claude/Codex) from
   * its config — nodes and the plumbing never touch this field.
   * */
  permissions?: LlmPermissions;
  /**
   * Reasoning level; spliced in by the instance from its config.
   * */
  effort?: LlmEffort;
  /**
   * Environment isolation of Claude Code: keep user skills/plugins/hooks/
   * memory out of the session (`--setting-sources project`), the skill
   * listing (`--disable-slash-commands`) and the volatile system prompt
   * sections (`--exclude-dynamic-system-prompt-sections` — cwd/env/git
   * status, otherwise every file edit invalidates the cache prefix). Spliced
   * in by the instance from its config; only the claude adapter translates
   * it — for codex it is a documented no-op (there are no equivalents, and
   * it reads AGENTS.md on its own with no off switch).
   * */
  isolated?: boolean;
}

export interface LlmResult {
  /**
   * Whose adapter answered — goes into artifacts and the context's session
   * affinity.
   * */
  provider: ProviderName;
  sessionId?: string;
  /**
   * The model's final answer text.
   * */
  resultText: string;
  isError: boolean;
  timedOut: boolean;
  /**
   * Provider-specific error subtype (error_max_turns, turn.failed, …) — for diagnostics.
   * */
  errorSubtype?: string;
  /**
   * Subscription limit: do not retry immediately — wait for recovery
   * (waitLimit) or resume the run after the reset.
   * */
  rateLimited: boolean;
  costUsd?: number;
  numTurns?: number;
  /**
   * Raw CLI response (envelope/events) — stored in artifacts as-is.
   * */
  raw?: unknown;
  stderr: string;
  exitCode: number | null;
}

/**
 * LLM backend strategy. Implementations are adapters over a concrete vendor's
 * CLI; selected per node via the `provider:model` model spec (see modelSpec.ts).
 * */
export interface LlmProvider {
  readonly name: ProviderName;
  invoke(invocation: LlmInvocation): Promise<LlmResult>;
  /**
   * Cheap "has the subscription limit recovered?" probe for the wait-limit
   * loop. true — the main call may be retried.
   * */
  probe(): Promise<boolean>;
}
