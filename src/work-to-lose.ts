import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { dirtyFiles, ignoredFiles, recordedSubmoduleCommit, submodules, unpushedCommits } from './git.ts';
import { CliError } from './proc.ts';

/**
 * The operation to stop when the worktree has work to lose. It is `'recreating'` for relocate, or `{ removing }` for teardown. At teardown, a
 * file at the same path in the folder `removing` keeps a copy. Production passes the main checkout. The folder need not hold git objects.
 */
export type Guarded = 'recreating' | { removing: string };

/**
 * The path segments of ignored build, install and tool output. An ignored file with one of them in its path, or with a name that ends in
 * `.tsbuildinfo`, is not hard to rebuild.
 */
export const REBUILDABLE: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.DS_Store',
  '.cache',
  '.next',
  '.nuxt',
  '.output',
  '.turbo',
  '.pytest_cache',
  '.ruff_cache',
  '.mypy_cache',
  '__pycache__',
  '.venv',
];

/** Tells if the ignored `file` is build, install or tool output: a whole segment of its path is in `segments`, or its name ends in `.tsbuildinfo`. */
const isRebuildable = (file: string, segments: readonly string[]): boolean => file.endsWith('.tsbuildinfo') || file.split('/').some(segment => segments.includes(segment));

/** The size of each chunk that {@link sameFile} compares. */
const COMPARE_CHUNK = 64 * 1024;

/** Reads into `buffer` from `fd` until it is full or the file ends. Returns the count of bytes read. */
const readChunk = (fd: number, buffer: Buffer): number => {
  let filled = 0;
  for (;;) {
    const count = readSync(fd, buffer, filled, buffer.length - filled, null);
    if (count === 0) {
      return filled;
    }
    filled += count;
  }
};

/** Tells if `left` and `right` are regular files with the same bytes. It compares them chunk by chunk and stops at the first difference. */
const sameFile = (left: string, right: string): boolean => {
  if (![left, right].every(file => lstatSync(file, { throwIfNoEntry: false })?.isFile() === true)) {
    return false;
  }
  const leftFd = openSync(left, 'r');
  try {
    const rightFd = openSync(right, 'r');
    try {
      const [leftChunk, rightChunk] = [Buffer.alloc(COMPARE_CHUNK), Buffer.alloc(COMPARE_CHUNK)];
      for (;;) {
        const leftCount = readChunk(leftFd, leftChunk);
        const rightCount = readChunk(rightFd, rightChunk);
        if (!leftChunk.subarray(0, leftCount).equals(rightChunk.subarray(0, rightCount))) {
          return false;
        }
        if (leftCount < COMPARE_CHUNK) {
          return true;
        }
      }
    } finally {
      closeSync(rightFd);
    }
  } finally {
    closeSync(leftFd);
  }
};

/** The commit that `revision` of the submodule folder `<main>/<parent>` records for `sub`, a path relative to `main`, or null when `revision` is null. */
const recordedUnder = async (main: string, parent: string, revision: Promise<string | null> | string, sub: string): Promise<string | null> => {
  const commit = await revision;
  return commit === null ? null : await recordedSubmoduleCommit(path.join(main, parent), commit, path.relative(parent, sub));
};

/**
 * For each submodule in `subs`, the commit that the main checkout `main` records for it. `HEAD` of `main` records it for a top submodule. For a
 * nested submodule, the commit of its parent records it, and that parent is the first initialized submodule above it. A submodule gets null
 * when the submodule folder of `main` does not hold that commit, or when its parent has no commit.
 */
const retainedCommits = (subs: string[], main: string): Map<string, Promise<string | null>> => {
  const retained = new Map<string, Promise<string | null>>();
  for (const sub of subs) {
    let parent = path.dirname(sub);
    while (parent !== '.' && !retained.has(parent)) {
      parent = path.dirname(parent);
    }
    retained.set(sub, recordedUnder(main, parent, retained.get(parent) ?? 'HEAD', sub));
  }
  return retained;
};

/**
 * The changes of the worktree at `dir`, and for each submodule in `subs`, its changes and the commits that no remote branch holds. A commit in the history
 * of the commit that `main` records does not count when the submodule folders of `main` and of `dir` hold that recorded commit.
 */
const changesIn = async (dir: string, subs: string[], main: string): Promise<string[]> => {
  const [own, nested] = await Promise.all([
    dirtyFiles(dir),
    Promise.all(
      [...retainedCommits(subs, main)].map(async ([sub, retained]) => {
        const subDir = path.join(dir, sub);
        const kept = await retained;
        const [files, commits] = await Promise.all([dirtyFiles(subDir), unpushedCommits(subDir, kept === null ? [] : [kept])]);
        return [...files.map(file => `${sub}: ${file}`), ...commits.map(commit => `${sub}: unpushed ${commit}`)];
      }),
    ),
  ]);
  return [...own, ...nested.flat()];
};

/**
 * The ignored files of the worktree at `dir` and of each submodule in `subs` that are hard to rebuild, as paths relative to `dir`. An entry
 * that ends with `/` is a folder: a nested repository, or a folder that cannot be read. An ignored file with one of `segments` in its path is
 * not hard to rebuild.
 */
const hardToRebuildIn = async (dir: string, subs: string[], segments: readonly string[]): Promise<string[]> => {
  const ignoredIn = async (sub: string): Promise<string[]> => {
    const files = await ignoredFiles(path.join(dir, sub), segments);
    return files.map(file => `${sub}/${file}`);
  };
  const [own, nested] = await Promise.all([ignoredFiles(dir, segments), Promise.all(subs.map(ignoredIn))]);
  return [...own, ...nested.flat()].filter(file => !isRebuildable(file, segments));
};

/**
 * Throws `dirty_worktree` when `operation` stops on the work to lose in the worktree at `dir`, submodules at each depth included. Relocate
 * stops only on changes, and gives each hard-to-rebuild file to carry. Teardown gives an empty list. It also stops on each hard-to-rebuild
 * file that is not the same, byte for byte, as the file at the same path in the main checkout.
 *
 * `main` is the main checkout: the commit that its `HEAD` records for a submodule, and each ancestor of it, is not work to lose when the two
 * submodule folders hold that commit. The guard only reads `main`, with `git ls-tree` and `git cat-file -e`.
 *
 * `rebuildable` holds the path segments that the options file adds to {@link REBUILDABLE} for the repository.
 *
 * The error holds `changes`, `hardToRebuild` and `files`. `changes` holds the `git status --porcelain` lines, then for each submodule its
 * `<sub>: <line>` and `<sub>: unpushed <commit>` entries. `hardToRebuild` holds the blocking hard-to-rebuild files, relative to `dir`.
 * `files` holds the changes, then a `!! <path>` entry for each blocking hard-to-rebuild file.
 */
export const guardWorkToLose = async (dir: string, operation: Guarded, main: string, rebuildable: readonly string[]): Promise<string[]> => {
  const subs = await submodules(dir);
  const [changes, hardToRebuild] = await Promise.all([changesIn(dir, subs, main), hardToRebuildIn(dir, subs, [...REBUILDABLE, ...rebuildable])]);
  const { blocking, carried, doing }: { blocking: string[]; carried: string[]; doing: string } =
    operation === 'recreating'
      ? { blocking: [], carried: hardToRebuild, doing: operation }
      : { blocking: hardToRebuild.filter(file => !sameFile(path.join(dir, file), path.join(operation.removing, file))), carried: [], doing: 'removing' };
  const files = [...changes, ...blocking.map(file => `!! ${file}`)];
  if (files.length > 0) {
    throw new CliError('dirty_worktree', `${dir} has work that ${doing} it would lose`, { changes, existing: dir, files, hardToRebuild: blocking });
  }
  return carried;
};
