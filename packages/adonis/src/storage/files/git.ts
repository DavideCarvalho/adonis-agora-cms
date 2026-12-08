/**
 * Version history from git.
 *
 * The `files` store has no version table, and it does not need one: an entry is a file, and the
 * repository already keeps every state of it, attributed and dated. `versions()` reads the log of
 * the file, `version()` the file at a commit.
 *
 * Every function degrades rather than throws when git is missing or the directory is not a work
 * tree: a project that ships content without git still works, it just has no history.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type GitCommit = {
  sha: string;
  date: Date;
  author: string | null;
  message: string;
};

const FIELD = '\u001f';
const FORMAT = ['%H', '%aI', '%an', '%s'].join(FIELD);
const TIMEOUT = 10_000;

async function git(directory: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run('git', ['-C', directory, ...args], {
      timeout: TIMEOUT,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return null;
  }
}

/** Whether `directory` is inside a work tree — false when git is not installed. */
export async function isGitWorkTree(directory: string): Promise<boolean> {
  const output = await git(directory, ['rev-parse', '--is-inside-work-tree']);
  return output?.trim() === 'true';
}

/**
 * Commits that touched a file, newest first.
 *
 * `path` is relative to `directory`; `--follow` keeps the history across a rename, which is what
 * a slug change is.
 */
export async function fileHistory(
  directory: string,
  path: string,
  limit = 100,
): Promise<GitCommit[]> {
  const output = await git(directory, [
    'log',
    '--follow',
    `--max-count=${Math.max(1, limit)}`,
    `--format=${FORMAT}`,
    '--',
    path,
  ]);
  if (!output) return [];
  return parseLog(output);
}

/** The whole history of a directory, for tooling that counts documents over time. */
export async function directoryHistory(
  directory: string,
  path: string,
  limit = 100,
): Promise<GitCommit[]> {
  const output = await git(directory, [
    'log',
    `--max-count=${Math.max(1, limit)}`,
    `--format=${FORMAT}`,
    '--',
    path,
  ]);
  if (!output) return [];
  return parseLog(output);
}

function parseLog(output: string): GitCommit[] {
  return output
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [sha = '', date = '', author = '', ...rest] = line.split(FIELD);
      return {
        sha,
        date: new Date(date),
        author: author === '' ? null : author,
        message: rest.join(FIELD),
      };
    })
    .filter((commit) => commit.sha !== '');
}

/** The file at a commit, or `null` when that commit does not have it. */
export async function fileAt(directory: string, path: string, sha: string): Promise<string | null> {
  // `./` resolves the pathspec against `directory`, not the repository root.
  return git(directory, ['show', `${sha}:./${path}`]);
}

/** The last commit that touched a file — used as the "changed by" of a document. */
export async function lastCommit(directory: string, path: string): Promise<GitCommit | null> {
  const commits = await fileHistory(directory, path, 1);
  return commits[0] ?? null;
}

/** Restores a file to a commit. Returns false when the commit does not have it. */
export async function restoreFile(directory: string, path: string, sha: string): Promise<boolean> {
  const output = await git(directory, ['checkout', sha, '--', path]);
  return output !== null;
}
