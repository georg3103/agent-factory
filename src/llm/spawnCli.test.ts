import { FakeChild, makeFakeSpawn } from './fakeSpawn.js';
import { PIPE_DRAIN_GRACE_MS, runCli } from './spawnCli.js';

/**
 * A child whose stdout pipe is held by an orphaned grandchild: 'exit'
 * arrives, 'close' never does (the real claude-worker-after-SIGKILL
 * scenario).
 * */
class OrphanPipeChild extends FakeChild {
  public stdoutDestroyed = false;

  constructor() {
    super();
    Object.assign(this.stdout, {
      destroy: () => {
        this.stdoutDestroyed = true;
      },
    });
    Object.assign(this.stderr, { destroy: () => undefined });
  }

  public override kill(signal?: string) {
    this.killedWith = signal;
    this.emit('exit', null);

    return true;
  }
}

const request = (timeoutMs: number) => ({
  command: 'fake-cli',
  args: [],
  stdin: 'prompt',
  timeoutMs,
  cwd: '/tmp',
});

describe('runCli: settling with hanging pipes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("'exit' without 'close' — resolves after the pipe-drain grace with the accumulated output", async () => {
    const child = new OrphanPipeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const promise = runCli(request(60_000), spawnFn);

    child.stdout.emit('data', Buffer.from('partial output'));
    child.emit('exit', 1);
    vi.advanceTimersByTime(PIPE_DRAIN_GRACE_MS);

    await expect(promise).resolves.toMatchObject({
      stdout: 'partial output',
      exitCode: 1,
      timedOut: false,
    });
    expect(child.stdoutDestroyed).toBe(true);
  });

  it("'close' within the grace period — a normal resolve, exactly once", async () => {
    const child = new OrphanPipeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const promise = runCli(request(60_000), spawnFn);

    child.emit('exit', 0);
    child.stdout.emit('data', Buffer.from('late chunk'));
    child.emit('close', 0);

    await expect(promise).resolves.toMatchObject({
      stdout: 'late chunk',
      exitCode: 0,
      timedOut: false,
    });
    // The normal 'close' made it in time — force-destroying the streams was not needed.
    expect(child.stdoutDestroyed).toBe(false);
    // The grace timer burning down afterwards must not break the process with a second resolve.
    vi.advanceTimersByTime(PIPE_DRAIN_GRACE_MS);
  });

  it("timeout with a grandchild holding the pipe: SIGKILL + 'exit' without 'close' → timedOut", async () => {
    const child = new OrphanPipeChild();
    const { spawnFn } = makeFakeSpawn(child);
    const promise = runCli(request(1_000), spawnFn);

    vi.advanceTimersByTime(1_000);

    expect(child.killedWith).toBe('SIGKILL');

    vi.advanceTimersByTime(PIPE_DRAIN_GRACE_MS);

    await expect(promise).resolves.toMatchObject({ timedOut: true, exitCode: null });
  });
});
