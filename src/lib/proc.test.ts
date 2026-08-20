import { runCommand } from './proc.js';

const CWD = process.cwd();

describe('runCommand', () => {
  it('normal exit: code and output are intact', async () => {
    const result = await runCommand('node', ['-e', 'console.log("hello"); process.exit(3)'], {
      cwd: CWD,
      timeoutMs: 30_000,
    });

    expect(result.code).toBe(3);
    expect(result.stdout).toContain('hello');
    expect(result.timedOut).toBe(false);
  });

  it('an orphaned grandchild with inherited stdout does not delay the resolve beyond the drain window', async () => {
    // The parent spawns a detached grandchild that holds the inherited stdout
    // for 60 seconds, and dies immediately. The old 'close'-based resolve waited
    // for the grandchild; the new one is 'exit' + a 2s drain.
    const script = `
      const { spawn } = require('node:child_process');
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
        detached: true,
        stdio: ['ignore', 'inherit', 'inherit'],
      }).unref();
      console.log('parent finished');
    `;
    const startedAt = Date.now();
    const result = await runCommand('node', ['-e', script], { cwd: CWD, timeoutMs: 30_000 });
    const elapsed = Date.now() - startedAt;

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('parent finished');
    expect(result.timedOut).toBe(false);
    expect(elapsed).toBeLessThan(10_000);
  }, 15_000);

  it('timeout: SIGKILL and timedOut=true', async () => {
    const result = await runCommand('node', ['-e', 'setTimeout(() => {}, 60000)'], {
      cwd: CWD,
      timeoutMs: 500,
    });

    expect(result.timedOut).toBe(true);
    expect(result.code).toBeNull();
  }, 15_000);

  it('nonexistent command: the spawn error goes to stderr, not thrown as an exception', async () => {
    const result = await runCommand('no-such-binary-here', [], { cwd: CWD, timeoutMs: 5_000 });

    expect(result.code).toBeNull();
    expect(result.stderr).toContain('ENOENT');
  });
});
