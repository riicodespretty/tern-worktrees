import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { commitsOffRemotes, dirtyFiles, gitlinks, heldCommits, ignoredFiles, recordedSubmoduleCommit, stashCommits, submodules, unpushedCommits } from './git.ts';
import type { CommitId } from './git.ts';
import type { WorktreeKind } from './paths.ts';
import { CliError } from './proc.ts';

/**
 * The operation to stop when the worktree has work to lose. It is `'recreating'` for relocate, or `{ removing, kind }` for teardown, where
 * `kind` is the type of the worktree. At teardown, a file at the same path in the folder `removing` keeps a copy. Production passes the main
 * checkout. The folder need not hold git objects. For a checkout, a commit that `removing` holds ({@link heldCommits}) is not work to lose.
 */
export type Guarded = 'recreating' | { removing: string; kind: WorktreeKind };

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

/**
 * The files in `relative`, a path in `dir`, at each depth, relative to `dir`. It follows no symbolic link: a link is one file. A missing
 * path, or a path below a file, gives none. A folder that it cannot read is one entry `<path>/`, so it blocks.
 */
const filesUnder = (dir: string, relative: string): string[] => {
  try {
    const stat = lstatSync(path.join(dir, relative), { throwIfNoEntry: false });
    if (!stat) {
      return [];
    }
    if (!stat.isDirectory()) {
      return [relative];
    }
    return readdirSync(path.join(dir, relative)).flatMap(name => filesUnder(dir, `${relative}/${name}`));
  } catch (error) {
    // SAFETY: node:fs throws a Node error, which has an optional string `code`.
    return (error as NodeJS.ErrnoException).code === 'ENOTDIR' ? [] : [`${relative}/`];
  }
};

/** The files in each submodule folder that the index of the worktree at `dir`, or of a submodule in `subs`, records and that is not initialized. */
const uninitializedFiles = async (dir: string, subs: string[]): Promise<string[]> => {
  const linksIn = async (sub: string): Promise<string[]> => {
    const links = await gitlinks(path.join(dir, sub));
    return links.map(link => path.posix.join(sub, link));
  };
  const links = await Promise.all(['', ...subs].map(linksIn));
  return links
    .flat()
    .filter(link => !subs.includes(link))
    .flatMap(link => filesUnder(dir, link));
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
 * The entries of the work that only the git folder of a checkout holds: `unpushed <commit>` for each commit of its `HEAD`, branches and tags
 * that no remote branch holds, then `stash <commit>` for each stash entry, less each commit that the main checkout `checkout` holds
 * ({@link heldCommits}). The checkout opened as a copy of the main checkout, so it starts with the commits and stash entries of the main
 * checkout, and none of them counts. None when `checkout` is null: for a linked worktree, because its commits and stash stay in the repository,
 * and for relocate.
 */
const ownCommitsIn = async (dir: string, checkout: string | null): Promise<string[]> => {
  if (checkout === null) {
    return [];
  }
  const [commits, stashes] = await Promise.all([commitsOffRemotes(dir), stashCommits(dir)]);
  const held = await heldCommits(
    checkout,
    [...commits, ...stashes].map(commit => commit.hash),
  );
  const own = (label: string, list: CommitId[]): string[] => list.filter(commit => !held.has(commit.hash)).map(commit => `${label} ${commit.short}`);
  return [...own('unpushed', commits), ...own('stash', stashes)];
};

/**
 * The changes of the worktree at `dir`, the commits and stash entries that only a checkout holds ({@link ownCommitsIn}) when `checkout` names
 * its main checkout, and for each submodule in `subs`, its changes and the commits that no remote branch holds. A commit in the history of the
 * commit that `main` records does not count when the submodule folders of `main` and of `dir` hold that recorded commit.
 */
const changesIn = async (dir: string, subs: string[], main: string, checkout: string | null): Promise<string[]> => {
  const [own, commits, nested] = await Promise.all([
    dirtyFiles(dir),
    ownCommitsIn(dir, checkout),
    Promise.all(
      [...retainedCommits(subs, main)].map(async ([sub, retained]) => {
        const subDir = path.join(dir, sub);
        const kept = [await retained].filter((commit): commit is string => commit !== null);
        const [files, subCommits] = await Promise.all([dirtyFiles(subDir), unpushedCommits(subDir, kept)]);
        return [...files.map(file => `${sub}: ${file}`), ...subCommits.map(commit => `${sub}: unpushed ${commit}`)];
      }),
    ),
  ]);
  return [...own, ...commits, ...nested.flat()];
};

/**
 * The hard-to-rebuild files of the worktree at `dir` and of each submodule in `subs`, as paths relative to `dir`. `ignored` holds the ignored
 * files: an entry that ends with `/` is a folder, a nested repository or a folder that cannot be read. An ignored file with one of `segments`
 * in its path is not hard to rebuild. `uninitialized` holds the files in each submodule folder that is not initialized, which no git listing
 * sees.
 */
const hardToRebuildIn = async (dir: string, subs: string[], segments: readonly string[]): Promise<{ ignored: string[]; uninitialized: string[] }> => {
  const ignoredIn = async (sub: string): Promise<string[]> => {
    const files = await ignoredFiles(path.join(dir, sub), segments);
    return files.map(file => `${sub}/${file}`);
  };
  const [own, nested, uninitialized] = await Promise.all([ignoredFiles(dir, segments), Promise.all(subs.map(ignoredIn)), uninitializedFiles(dir, subs)]);
  return { ignored: [...own, ...nested.flat()].filter(file => !isRebuildable(file, segments)), uninitialized };
};

/**
 * Throws `dirty_worktree` when `operation` stops on the work to lose in the worktree at `dir`, submodules at each depth included. Relocate
 * stops on changes and on each file in a submodule folder that is not initialized, and gives each ignored hard-to-rebuild file to carry.
 * Teardown gives an empty list. It also stops on each hard-to-rebuild file that is not the same, byte for byte, as the file at the same path in
 * the main checkout.
 *
 * Each file in a submodule folder that is not initialized is hard to rebuild, because no git listing sees it. Relocate stops on those files and
 * carries none of them.
 *
 * `main` is the main checkout: the commit that its `HEAD` records for a submodule, and each ancestor of it, is not work to lose when the two
 * submodule folders hold that commit. The guard only reads `main`, with `git ls-tree` and `git cat-file -e`, and for a checkout `git rev-list`.
 *
 * `rebuildable` holds the path segments that the options file adds to {@link REBUILDABLE} for the repository. They apply to ignored files only.
 *
 * The error holds `changes`, `hardToRebuild` and `files`. `changes` holds the `git status --porcelain` lines, then for a checkout an
 * `unpushed <commit>` entry for each commit that no remote branch and not the main checkout holds and a `stash <commit>` entry for each stash
 * entry that the main checkout does not hold, then for each submodule its `<sub>: <line>` and `<sub>: unpushed <commit>` entries. `hardToRebuild` holds the blocking
 * hard-to-rebuild files, relative to `dir`.
 * `files` holds the changes, then a `!! <path>` entry for each blocking hard-to-rebuild file.
 */
export const guardWorkToLose = async (dir: string, operation: Guarded, main: string, rebuildable: readonly string[]): Promise<string[]> => {
  const teardown = operation === 'recreating' ? null : operation;
  const checkout = teardown?.kind === 'checkout' ? teardown.removing : null;
  const subs = await submodules(dir);
  const [changes, found] = await Promise.all([changesIn(dir, subs, main, checkout), hardToRebuildIn(dir, subs, [...REBUILDABLE, ...rebuildable])]);
  const { blocking, carried, doing }: { blocking: string[]; carried: string[]; doing: string } =
    teardown === null
      ? { blocking: found.uninitialized, carried: found.ignored, doing: 'recreating' }
      : {
          blocking: [...found.ignored, ...found.uninitialized].filter(file => !sameFile(path.join(dir, file), path.join(teardown.removing, file))),
          carried: [],
          doing: 'removing',
        };
  const files = [...changes, ...blocking.map(file => `!! ${file}`)];
  if (files.length > 0) {
    throw new CliError('dirty_worktree', `${dir} has work that ${doing} it would lose`, { changes, existing: dir, files, hardToRebuild: blocking });
  }
  return carried;
};

/**
 * Throws `dirty_worktree` when the checkout at `dir` has work to lose: changes, commits or stash entries that only the checkout holds, or
 * submodule changes. `main` is the main checkout of `dir`. Ignored files do not count, because the checkout keeps them. The error has the fields
 * that teardown gives, with an empty `hardToRebuild`.
 */
export const guardCheckoutToFinish = async (dir: string, main: string): Promise<void> => {
  const changes = await changesIn(dir, await submodules(dir), main, main);
  if (changes.length > 0) {
    throw new CliError('dirty_worktree', `${dir} has work that finishing it would lose`, { changes, existing: dir, files: changes, hardToRebuild: [] });
  }
};
