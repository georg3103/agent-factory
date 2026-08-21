import { mkdir, rm, stat } from 'node:fs/promises';

export interface FileLockOptions {
  /**
   * Total time to wait for a busy lock before giving up.
   * */
  timeoutMs?: number;
  /**
   * Pause between acquisition attempts.
   * */
  retryDelayMs?: number;
  /**
   * A lock older than this age is considered abandoned by a crashed process
   * and is removed: the protected sections are millisecond-long JSON writes,
   * so a live holder cannot possibly hold the lock this long.
   * */
  staleMs?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Cross-process file lock via mkdir (atomic on POSIX): multiple workers /
 * CLI invocations writing the same index.json or batch state serialize
 * their read-modify-write sections. In-process mutexes are not enough —
 * parallel runs live in different processes and different worktrees,
 * while sharing the same runsRoot.
 * */
export const withFileLock = async <T>(
  filePath: string,
  fn: () => Promise<T>,
  options: FileLockOptions = {}
): Promise<T> => {
  const { timeoutMs = 10_000, retryDelayMs = 50, staleMs = 15_000 } = options;
  const lockDir = `${filePath}.lock`;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      await mkdir(lockDir);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // The lock's parent directory does not exist — no retry can ever
        // succeed, and retrying used to spin forever. Surface it.
        throw error;
      }

      try {
        const info = await stat(lockDir);

        if (Date.now() - info.mtimeMs > staleMs) {
          // Abandoned lock: the holder died between mkdir and rm. Remove it and
          // retry — a race between two "cleaners" is harmless: after rm, mkdir
          // atomically picks a single winner again.
          await rm(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // The lock vanished between mkdir and stat — retry, but stay bounded:
        // fall through to the shared deadline check below.
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for file lock ${lockDir} after ${timeoutMs}ms`);
      }

      await sleep(retryDelayMs);
    }
  }

  try {
    return await fn();
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
};
