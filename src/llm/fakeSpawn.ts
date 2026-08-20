import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

import type { SpawnFn } from './spawnCli.js';

/**
 * Test helper (used only from *.test.ts): a fake child process for testing
 * provider adapters without real CLIs.
 * */
export class FakeChild extends EventEmitter {
  public stdout = new EventEmitter();

  public stderr = new EventEmitter();

  public stdinData = '';

  public killedWith?: string;

  public stdin = {
    write: (data: string) => {
      this.stdinData += data;

      return true;
    },
    end: () => {},
  };

  public kill(signal?: string) {
    this.killedWith = signal;
    this.emit('close', null);

    return true;
  }
}

export const makeFakeSpawn = (
  child: FakeChild
): { spawnFn: SpawnFn; args: () => string[]; command: () => string } => {
  let capturedArgs: string[] = [];
  let capturedCommand = '';

  const spawnFn: SpawnFn = (command, args) => {
    capturedCommand = command;
    capturedArgs = args;

    return child as unknown as ChildProcess;
  };

  return { spawnFn, args: () => capturedArgs, command: () => capturedCommand };
};
