import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { gitBehindUpstream, gitCheckoutBranch, gitRefExists, porcelainPath } from './git.js';

const execFileAsync = promisify(execFile);

describe('porcelainPath', () => {
  it('strips the status columns', () => {
    expect(porcelainPath('?? packages/app/tests/stories/foo/1.test.ts')).toBe(
      'packages/app/tests/stories/foo/1.test.ts'
    );
    expect(porcelainPath(' M packages/app/src/file.ts')).toBe('packages/app/src/file.ts');
  });

  it('unquotes escaped paths (non-ASCII segments without core.quotepath=off)', () => {
    // Deliberately non-ASCII path segment: exercises unicode/quoted-path handling.
    expect(porcelainPath('?? "packages/app/tests/stories/Дивиденды/1.test.ts"')).toBe(
      'packages/app/tests/stories/Дивиденды/1.test.ts'
    );
  });
});

describe('branch from base', () => {
  let repoRoot: string;

  const git = (args: string[]) => execFileAsync('git', args, { cwd: repoRoot });

  beforeEach(async () => {
    repoRoot = await mkdtemp(join(tmpdir(), 'git-base-'));
    await git(['init', '-b', 'master']);
    await git(['config', 'user.email', 'test@test']);
    await git(['config', 'user.name', 'test']);
    await writeFile(join(repoRoot, 'a.txt'), 'a', 'utf-8');
    await git(['add', '.']);
    await git(['commit', '-m', 'master-1']);
    // Development branch with a commit that is absent from master.
    await git(['checkout', '-b', 'dev']);
    await writeFile(join(repoRoot, 'dev.txt'), 'dev', 'utf-8');
    await git(['add', '.']);
    await git(['commit', '-m', 'dev-1']);
  });

  afterEach(async () => {
    await rm(repoRoot, { recursive: true, force: true });
  });

  it('a branch created from master does not drag along the current branch commits', async () => {
    await gitCheckoutBranch(repoRoot, 'tests-x', { create: true, base: 'master' });

    const { stdout } = await git(['log', '--format=%s']);

    expect(stdout.trim().split('\n')).toEqual(['master-1']);
  });

  it('without base the branch forks off the current HEAD (behavior for existing scenarios)', async () => {
    await gitCheckoutBranch(repoRoot, 'tests-y', { create: true });

    const { stdout } = await git(['log', '--format=%s']);

    expect(stdout.trim().split('\n')).toEqual(['dev-1', 'master-1']);
  });

  it('gitRefExists distinguishes an existing ref from a missing one', async () => {
    expect(await gitRefExists(repoRoot, 'master')).toBe(true);
    expect(await gitRefExists(repoRoot, 'origin/master')).toBe(false);
  });

  it('without an upstream the behind count is not computed', async () => {
    expect(await gitBehindUpstream(repoRoot, 'master')).toBeUndefined();
  });
});
