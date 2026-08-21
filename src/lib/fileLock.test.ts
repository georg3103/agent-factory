import { mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { withFileLock } from './fileLock.js';

const tmpFile = async (): Promise<string> =>
  join(await mkdtemp(join(tmpdir(), 'file-lock-')), 'index.json');

describe('withFileLock', () => {
  it('serializes concurrent read-modify-write sections', async () => {
    const path = await tmpFile();

    await writeFile(path, '0', 'utf-8');

    const bump = () =>
      withFileLock(path, async () => {
        const value = Number.parseInt(await readFile(path, 'utf-8'), 10);

        // A pause inside the section widens the race window: without the lock, increments get lost.
        await new Promise((resolve) => setTimeout(resolve, 5));
        await writeFile(path, String(value + 1), 'utf-8');
      });

    await Promise.all(Array.from({ length: 10 }, bump));

    expect(await readFile(path, 'utf-8')).toBe('10');
  });

  it('returns the fn result and releases the lock after an exception', async () => {
    const path = await tmpFile();

    expect(await withFileLock(path, async () => 'ok')).toBe('ok');

    await expect(
      withFileLock(path, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    // Lock released — the next acquisition is instant.
    expect(await withFileLock(path, async () => 'again', { timeoutMs: 200 })).toBe('again');
  });

  it('removes an abandoned lock older than staleMs', async () => {
    const path = await tmpFile();
    const lockDir = `${path}.lock`;

    await mkdir(lockDir);
    const old = new Date(Date.now() - 60_000);

    await utimes(lockDir, old, old);

    expect(await withFileLock(path, async () => 'stolen', { timeoutMs: 500 })).toBe('stolen');
  });

  it('fails with a timeout when a live lock is never released', async () => {
    const path = await tmpFile();

    await mkdir(`${path}.lock`);

    await expect(
      withFileLock(path, async () => 'never', { timeoutMs: 150, staleMs: 60_000 })
    ).rejects.toThrow('Timed out waiting for file lock');
  });

  it('fails fast instead of spinning when the parent directory does not exist', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'file-lock-')), 'missing-dir', 'index.json');

    await expect(
      withFileLock(path, async () => 'never', { timeoutMs: 60_000 })
    ).rejects.toThrow(/ENOENT/);
  });
});
