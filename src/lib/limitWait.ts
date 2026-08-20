import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Waiting for an LLM provider's subscription limit to reset (--wait-limit).
 * CLIs do not report the exact reset time in machine-readable form, so once
 * per interval a cheap probe is made (LlmProvider.probe — a tiny call to the
 * provider that hit the limit): if it is not rateLimited, the limit window
 * has rolled over and the main call can be retried.
 * */

export const DEFAULT_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_WAIT_MS = 6 * 60 * 60 * 1000;

export type LimitProbe = () => Promise<boolean>;

export interface WaitForLimitOptions {
  /**
   * A probe of the failed call's provider (LlmProvider.probe).
   * */
  probe: LimitProbe;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  sleepFn?: (ms: number) => Promise<unknown>;
  log?: (line: string) => void;
}

/**
 * Waits for the limit to reset, up to maxWaitMs. true — it reset; false —
 * the deadline is exhausted (the caller falls back to the regular rate-limit
 * fatal with the --resume-run hint).
 * */
export const waitForLimitReset = async (options: WaitForLimitOptions): Promise<boolean> => {
  const {
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    probe,
    sleepFn = sleep,
    log,
  } = options;

  const deadline = Date.now() + maxWaitMs;

  while (Date.now() < deadline) {
    log?.(
      `Subscription limit hit — waiting ${Math.round(pollIntervalMs / 60_000)} min before probing…`
    );
    // The wait and the probe must run strictly in turn — that is what polling is
     
    await sleepFn(pollIntervalMs);

    // The probe depends on the wait having finished — nothing to parallelize
     
    if (await probe()) {
      log?.('Subscription limit restored — resuming the pipeline.');

      return true;
    }
  }

  log?.('Subscription limit did not reset within the wait budget — giving up.');

  return false;
};
