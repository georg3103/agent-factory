import { invokeClaude } from './claudeProvider.js';
import { invokeCodex } from './codexProvider.js';
import type { SpawnFn } from './spawnCli.js';

import type { LlmEffort, LlmInvocation, LlmPermissions, LlmResult, ProviderName } from './types.js';

/**
 * The invocation as nodes/plumbing see it: model, permissions and effort belong
 * to the instance — the call carries only what changes from request to request.
 * */
export type LlmInstanceCall = Omit<LlmInvocation, 'model' | 'permissions' | 'effort' | 'isolated'>;

/**
 * A configured LLM instance: a concrete tool + model + permissions, assembled
 * once (`new Claude({ model: 'sonnet', permissions })`) and handed out to
 * nodes via factories (`createAnalyzeNode(claudeSonnet)`).
 * */
export interface LlmInstance {
  readonly provider: ProviderName;
  /**
   * Model id without the prefix; undefined — the CLI's own default model.
   * */
  readonly model?: string;
  /**
   * Human-readable label ('claude:sonnet') — for usedModels/artifacts.
   * */
  readonly label: string;
  invoke(call: LlmInstanceCall): Promise<LlmResult>;
  /**
   * Cheap "has the subscription limit recovered?" probe for the wait-limit loop.
   * */
  probe(): Promise<boolean>;
}

export interface LlmInstanceConfig {
  /**
   * The tool's model id (without the provider prefix); unset — the CLI default.
   * */
  model?: string;
  effort?: LlmEffort;
  permissions?: LlmPermissions;
  /**
   * Environment isolation of the spawned session (see LlmInvocation.isolated).
   * */
  isolated?: boolean;
  /**
   * Working directory of limit-probing CLI calls (node invocations carry their
   * own cwd in the call).
   * */
  cwd: string;
  /**
   * Spawn override for tests (passed down to the adapter's runCli).
   * */
  spawnFn?: SpawnFn;
}

type Invoke = (invocation: LlmInvocation, spawnFn?: SpawnFn) => Promise<LlmResult>;

abstract class BaseLlm implements LlmInstance {
  public abstract readonly provider: ProviderName;

  constructor(protected readonly config: LlmInstanceConfig, private readonly invokeFn: Invoke) {}

  public get model(): string | undefined {
    return this.config.model;
  }

  public get label(): string {
    return this.config.model ? `${this.provider}:${this.config.model}` : this.provider;
  }

  public invoke(call: LlmInstanceCall): Promise<LlmResult> {
    return this.invokeFn(
      {
        ...call,
        model: this.config.model,
        effort: this.config.effort,
        permissions: this.config.permissions,
        isolated: this.config.isolated,
      },
      this.config.spawnFn
    );
  }

  public async probe(): Promise<boolean> {
    // Any other probe error also counts as "recovered": waiting longer is
    // pointless — let the main call retry and surface the real error.
    const result = await this.invoke({
      prompt: 'Answer with one word: ok',
      mode: 'read-only',
      maxTurns: 1,
      timeoutMs: 2 * 60 * 1000,
      cwd: this.config.cwd,
    });

    return !result.rateLimited;
  }
}

/**
 * Instance over the headless Claude Code CLI (`claude -p`, subscription
 * without an API key).
 * */
export class Claude extends BaseLlm {
  public readonly provider = 'claude' as const;

  constructor(config: LlmInstanceConfig) {
    super(config, invokeClaude);
  }
}

/**
 * Instance over the OpenAI Codex CLI (`codex exec`, ChatGPT-subscription sign-in).
 * */
export class Codex extends BaseLlm {
  public readonly provider = 'codex' as const;

  constructor(config: LlmInstanceConfig) {
    super(config, invokeCodex);
  }
}
