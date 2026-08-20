import { setTimeout as sleep } from 'node:timers/promises';

/**
 * A long-running batch must not die because of a flaky external API: a 503 on
 * a token endpoint or a brief API outage lasts minutes, while the batch runs
 * for hours. Eight attempts every 3 minutes cover a typical maintenance
 * window (~20 min).
 * */
export const DEFAULT_ATTEMPTS = 8;
export const DEFAULT_RETRY_DELAY_MS = 3 * 60 * 1000;

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleepFn?: (ms: number) => Promise<unknown>;
  log?: (line: string) => void;
  /**
   * What is being retried — for a human-readable log.
   * */
  label: string;
}

/**
 * Retries an async call on exceptions. Exhausting the attempts returns
 * undefined rather than throwing: the caller finishes normally (batch
 * summary), instead of crashing in the middle of the night.
 * */
export const withRetries = async <T>(
  action: () => Promise<T>,
  options: RetryOptions
): Promise<T | undefined> => {
  const {
    attempts = DEFAULT_ATTEMPTS,
    delayMs = DEFAULT_RETRY_DELAY_MS,
    sleepFn = sleep,
    log,
    label,
  } = options;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      // Attempts are strictly sequential — that is the whole point of retrying

      return await action();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      log?.(`${label}: attempt ${attempt}/${attempts} failed: ${message.split('\n')[0]}`);

      if (attempt < attempts) {
        log?.(`${label}: retrying in ${Math.round(delayMs / 60_000)} min`);
        // Pause before the next attempt — there is nothing to parallelize

        await sleepFn(delayMs);
      }
    }
  }

  log?.(`${label}: attempts exhausted — continuing without a result.`);

  return undefined;
};
