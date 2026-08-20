import { createClaudeProvider } from './claudeProvider.js';
import { createCodexProvider } from './codexProvider.js';

import type { LlmProvider, ProviderName } from './types.js';

/**
 * Registry of LLM strategies (Registry pattern): name → adapter.
 * The application creates the registry with its own cwd for probes;
 * tests substitute their own.
 * */
export type ProviderRegistry = Record<ProviderName, LlmProvider>;

export const createProviderRegistry = (opts: { cwd: string }): ProviderRegistry => ({
  claude: createClaudeProvider(opts),
  codex: createCodexProvider(opts),
});

export const getProvider = (name: ProviderName, registry: ProviderRegistry): LlmProvider =>
  registry[name];
