import { spawn } from 'node:child_process';

export interface ProcResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ProcOptions {
  cwd: string;
  timeoutMs: number;
  env?: Record<string, string>;
}

/**
 * Pipe drain window after 'exit': an orphaned grandchild (browser, vite) with
 * an inherited stdout keeps 'close' from ever firing, even after SIGKILLing the
 * child — we must not wait for it, and node has no use for the grandchild's late output.
 * */
const PIPE_DRAIN_MS = 2_000;

/**
 * Runs an external command with output capture and a hard timeout.
 * Resolves on 'exit' (+ a short pipe drain), not on 'close': 'close' waits for
 * stdio to shut down, which orphaned grandchildren can hold open indefinitely
 * (observed: 31 min with a 20-min timeout on the FIX node).
 * */
export const runCommand = (
  command: string,
  args: string[],
  options: ProcOptions
): Promise<ProcResult> =>
  new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      // CLI tool: child processes inherit the environment

      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);

    const settle = (result: ProcResult) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      resolvePromise(result);
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      settle({ code: null, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });

    child.on('exit', (code) => {
      const drain = setTimeout(() => settle({ code, stdout, stderr, timedOut }), PIPE_DRAIN_MS);

      // Happy path: the pipes closed on their own — return the result immediately.
      child.on('close', () => {
        clearTimeout(drain);
        settle({ code, stdout, stderr, timedOut });
      });
    });
  });

export const tail = (text: string, maxChars: number): string =>
  text.length > maxChars ? `…${text.slice(-maxChars)}` : text;
