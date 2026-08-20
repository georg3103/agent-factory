import type { ProviderName } from './types.js';

/**
 * A model spec is a universal address of "who thinks and with what":
 *   'opus'                → default provider, model opus
 *   'codex:gpt-5.1-codex' → provider codex, model gpt-5.1-codex
 *   'claude:'             → provider claude, model — its CLI's default
 * Used identically in pipeline node opts and in the --model flag.
 * */

export const PROVIDER_NAMES: readonly ProviderName[] = ['claude', 'codex'];

export interface ModelSpec {
  provider: ProviderName;
  model?: string;
}

const isProviderName = (value: string): value is ProviderName =>
  (PROVIDER_NAMES as readonly string[]).includes(value);

export const parseModelSpec = (
  spec: string | undefined,
  defaultProvider: ProviderName = 'claude'
): ModelSpec => {
  if (!spec) {
    return { provider: defaultProvider };
  }

  const colon = spec.indexOf(':');

  if (colon === -1) {
    return { provider: defaultProvider, model: spec };
  }

  const prefix = spec.slice(0, colon);
  const model = spec.slice(colon + 1);

  if (!isProviderName(prefix)) {
    throw new Error(
      `Unknown LLM provider "${prefix}" in model spec "${spec}". Known providers: ${PROVIDER_NAMES.join(
        ', '
      )}`
    );
  }

  return { provider: prefix, model: model || undefined };
};

/**
 * Spec validation without resolving (for the strict config schema).
 * */
export const isValidModelSpec = (spec: string): boolean => {
  try {
    parseModelSpec(spec);

    return true;
  } catch {
    return false;
  }
};
