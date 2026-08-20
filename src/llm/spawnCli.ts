import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';

/**
 * Shared headless-CLI spawn for provider adapters: prompt via stdin,
 * stdout/stderr capture, hard timeout with SIGKILL. Parsing the output is
 * the concrete adapter's job (a JSON envelope for claude, JSONL for codex).
 * */

export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; stdio: ['pipe', 'pipe', 'pipe'] }
) => ChildProcess;

export interface CliRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  /**
   * An error of the spawn itself (command not found etc.) — not a CLI error.
   * */
  spawnError?: string;
}

export interface CliRunRequest {
  command: string;
  args: string[];
  stdin: string;
  timeoutMs: number;
  cwd: string;
}

/**
 * Pause between 'exit' and the forced resolve: an orphaned grandchild of the
 * CLI (claude spawns workers) can hold the stdout pipe indefinitely after the
 * parent's SIGKILL — 'close' then never arrives at all (seen in the wild:
 * a fix stage lived 31 minutes on a 20-minute timeout). Normally 'close'
 * makes it in time.
 * */
export const PIPE_DRAIN_GRACE_MS = 2_000;

export const runCli = (request: CliRunRequest, spawnFn: SpawnFn = spawn): Promise<CliRunResult> =>
  new Promise((resolvePromise) => {
    const child = spawnFn(request.command, request.args, {
      cwd: request.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let drainTimeout: NodeJS.Timeout | undefined;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, request.timeoutMs);

    const settle = (result: CliRunResult) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);

      if (drainTimeout) {
        clearTimeout(drainTimeout);
      }

      resolvePromise(result);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      settle({ stdout, stderr, exitCode: null, timedOut, spawnError: error.message });
    });

    // The process died — give the pipes a chance to drain via the normal
    // 'close'; if an orphaned grandchild holds it, force-destroy the streams
    // and resolve with what we have.
    child.on('exit', (exitCode) => {
      drainTimeout = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle({ stdout, stderr, exitCode, timedOut });
      }, PIPE_DRAIN_GRACE_MS);
    });

    child.on('close', (exitCode) => {
      settle({ stdout, stderr, exitCode, timedOut });
    });

    child.stdin?.write(request.stdin);
    child.stdin?.end();
  });
