import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const gitStatusPorcelain = async (repoRoot: string, pathspec?: string): Promise<string> => {
  // core.quotepath=off: otherwise non-ASCII paths (e.g. Cyrillic directory
  // names) come back escaped and quoted, breaking path comparisons.
  // -uall: new directories are expanded down to files instead of collapsing into "dir/".
  const args = ['-c', 'core.quotepath=off', 'status', '--porcelain', '-uall'];

  if (pathspec) {
    args.push('--', pathspec);
  }

  const { stdout } = await execFileAsync('git', args, { cwd: repoRoot });

  // trimEnd, not trim: in lines like " M path" the leading space is the status
  // column; trim() would strip it from the first line and porcelainPath would
  // eat the first letter of the path.
  return stdout.trimEnd();
};

/**
 * Path from a porcelain output line: strips the status columns + handles quoting.
 * */
export const porcelainPath = (line: string): string => {
  const raw = line.slice(3).trim();

  return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
};

/**
 * File contents at HEAD (the base version for the test-id-only edit validator).
 * */
export const gitShowHead = async (repoRoot: string, path: string): Promise<string> => {
  const { stdout } = await execFileAsync('git', ['show', `HEAD:${path}`], {
    cwd: repoRoot,
    maxBuffer: 10 * 1024 * 1024,
  });

  return stdout;
};

/**
 * Paths staged BEFORE the agent started working: the index belongs to the user
 * (`git add` before linting is common practice in this repository), and the
 * agent has no right to commit it or reset it.
 * */
export const gitStagedPaths = async (repoRoot: string): Promise<string[]> => {
  const { stdout } = await execFileAsync('git', ['diff', '--cached', '--name-only'], {
    cwd: repoRoot,
    maxBuffer: 10 * 1024 * 1024,
  });

  return stdout.split('\n').filter(Boolean);
};

export const gitHeadSha = async (repoRoot: string): Promise<string> => {
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });

  return stdout.trim();
};

export const gitCurrentBranch = async (repoRoot: string): Promise<string> => {
  const { stdout } = await execFileAsync('git', ['branch', '--show-current'], { cwd: repoRoot });

  return stdout.trim();
};

export const gitBranchExists = async (repoRoot: string, branch: string): Promise<boolean> => {
  const { stdout } = await execFileAsync('git', ['branch', '--list', branch], { cwd: repoRoot });

  return Boolean(stdout.trim());
};

/**
 * Whether a ref exists (branch, tag, sha, origin/master) — without failing when it is absent.
 * */
export const gitRefExists = async (repoRoot: string, ref: string): Promise<boolean> => {
  try {
    await execFileAsync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      cwd: repoRoot,
    });

    return true;
  } catch {
    return false;
  }
};

/**
 * base is provided only on creation: the new branch forks off it rather than
 * off the current HEAD. Otherwise tests would land on top of the agent's
 * development branch and the PR would drag its commits along.
 * */
export const gitCheckoutBranch = async (
  repoRoot: string,
  branch: string,
  { create = false, base }: { create?: boolean; base?: string } = {}
): Promise<void> => {
  const args = create ? ['checkout', '-b', branch, ...(base ? [base] : [])] : ['checkout', branch];

  await execFileAsync('git', args, { cwd: repoRoot });
};

/**
 * How many commits ref is behind its upstream (origin/<ref>).
 * undefined — there is no upstream, so there is nothing to compare against.
 * */
export const gitBehindUpstream = async (
  repoRoot: string,
  ref: string
): Promise<number | undefined> => {
  const upstream = `origin/${ref}`;

  if (!(await gitRefExists(repoRoot, upstream))) {
    return undefined;
  }

  const { stdout } = await execFileAsync('git', ['rev-list', '--count', `${ref}..${upstream}`], {
    cwd: repoRoot,
  });

  return Number.parseInt(stdout.trim(), 10) || 0;
};

export const gitBranchSha = async (repoRoot: string, branch: string): Promise<string> => {
  const { stdout } = await execFileAsync('git', ['rev-parse', branch], { cwd: repoRoot });

  return stdout.trim();
};

export const gitDeleteBranch = async (repoRoot: string, branch: string): Promise<void> => {
  await execFileAsync('git', ['branch', '-D', branch], { cwd: repoRoot });
};

/**
 * A single working-tree patch for the given paths, INCLUDING untracked files.
 * Built through a temporary index (GIT_INDEX_FILE): the user's index is left
 * untouched — `git add` before linting is common practice in this repository.
 * */
export const gitDiffIncludingUntracked = async (
  repoRoot: string,
  paths: string[]
): Promise<string> => {
  if (!paths.length) {
    return '';
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'agent-factory-index-'));
  // git inherits the process environment (PATH, HOME); only the index is swapped

  const env = { ...process.env, GIT_INDEX_FILE: join(tempDir, 'index') };

  try {
    await execFileAsync('git', ['read-tree', 'HEAD'], { cwd: repoRoot, env });
    await execFileAsync('git', ['add', '-A', '--', ...paths], { cwd: repoRoot, env });

    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=off', 'diff', '--cached', '--binary', 'HEAD', '--', ...paths],
      { cwd: repoRoot, env, maxBuffer: 50 * 1024 * 1024 }
    );

    return stdout;
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
};

export const gitCheckoutPaths = async (repoRoot: string, paths: string[]): Promise<void> => {
  if (!paths.length) {
    return;
  }

  await execFileAsync('git', ['checkout', '--', ...paths], { cwd: repoRoot });
};
