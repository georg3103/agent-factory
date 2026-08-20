import { withRetries } from './retry.js';

const noSleep = () => Promise.resolve();

describe('withRetries', () => {
  it('success on the first attempt — no pauses and no error logs', async () => {
    const log = vi.fn();

    const result = await withRetries(() => Promise.resolve(42), {
      label: 'flaky-api',
      sleepFn: noSleep,
      log,
    });

    expect(result).toBe(42);
    expect(log).not.toHaveBeenCalled();
  });

  it('two failures, then success — returns the result', async () => {
    const action = vi
      .fn()
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockResolvedValue({ id: 1 });
    const log = vi.fn();

    const result = await withRetries(action, {
      label: 'flaky-api',
      sleepFn: noSleep,
      log,
    });

    expect(result).toEqual({ id: 1 });
    expect(action).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('attempt 1/8'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('503 Service Unavailable'));
  });

  it('all attempts exhausted — undefined, not an exception', async () => {
    const action = vi.fn().mockRejectedValue(new Error('down'));
    const log = vi.fn();

    const result = await withRetries(action, {
      label: 'flaky-api',
      attempts: 3,
      sleepFn: noSleep,
      log,
    });

    expect(result).toBeUndefined();
    expect(action).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('attempts exhausted'));
  });

  it('only the first line of a multi-line error goes to the log', async () => {
    const action = vi
      .fn()
      .mockRejectedValueOnce(new Error('scripts/x.mjs failed: exit=1\nhuge stderr\nmore lines'))
      .mockResolvedValue('ok');
    const log = vi.fn();

    await withRetries(action, { label: 'flaky-api', sleepFn: noSleep, log });

    expect(log).toHaveBeenCalledWith(expect.stringContaining('exit=1'));
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('huge stderr'));
  });
});
