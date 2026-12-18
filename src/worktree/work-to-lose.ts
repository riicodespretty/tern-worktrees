import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";

import type { WorktreeKind } from "@/config/paths.ts";
import { CliError } from "@/core/proc.ts";
import { filesIn } from "@/git/folder-files.ts";
import { dirtyFiles, fetchOrigin, ignoredEntries } from "@/git/git.ts";
import {
  commitsOffRemotes,
  heldCommits,
  remoteTips,
  stashCommits,
  unpushedCommits,
} from "@/git/history.ts";
import type { CommitId } from "@/git/history.ts";
import {
  gitlinks,
  recordedSubmoduleCommit,
  submodules,
} from "@/git/submodules.ts";

/** The operation to stop when the worktree has work to lose: `'recreating'` for relocate, or `{ removing }` for teardown, with the type of the worktree. */
export type Guarded = "recreating" | { removing: WorktreeKind };

const REMOVING: Record<WorktreeKind, "removing"> = {
  checkout: "removing",
  linked: "removing",
};

/**
 * The path segments of ignored build, install and tool output. An ignored file with one of them in its path, or with a name that ends in
 * `.tsbuildinfo`, is not hard to rebuild.
 */
export const REBUILDABLE: readonly string[] = [
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".DS_Store",
  ".cache",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  "__pycache__",
  ".venv",
];

/** The size of each chunk that {@link sameFile} compares. */
const COMPARE_CHUNK = 64 * 1024;

/**
 * Reads into `buffer` from `fd` until it is full or the file ends. Returns the count of bytes read.
 *
 * @param fd - The file descriptor to read from.
 * @param buffer - The buffer that gets the bytes.
 * @returns The count of bytes that the read puts in `buffer`.
 */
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

/**
 * Tells if `file` is not a regular file: a path that is missing or that it cannot read is not one, so a compare does not open it.
 *
 * @param file - The path of the file to check.
 * @returns True when `file` is missing, cannot be read, or is not a regular file.
 */
const notRegularFile = (file: string): boolean => {
  try {
    return !lstatSync(file).isFile();
  } catch {
    return true;
  }
};

/**
 * Tells if `left` and `right` are regular files with the same bytes. It compares them chunk by chunk and stops at the first difference.
 *
 * @param left - The path of the first file to compare.
 * @param right - The path of the second file to compare.
 * @returns True when the two files are regular files with the same bytes.
 */
const sameFile = (left: string, right: string): boolean => {
  if ([left, right].some(notRegularFile)) {
    return false;
  }

  const leftFd = openSync(left, "r");

  try {
    const rightFd = openSync(right, "r");

    try {
      const [leftChunk, rightChunk] = [
        Buffer.alloc(COMPARE_CHUNK),
        Buffer.alloc(COMPARE_CHUNK),
      ];

      for (;;) {
        const leftCount = readChunk(leftFd, leftChunk);
        const rightCount = readChunk(rightFd, rightChunk);

        if (
          !leftChunk
            .subarray(0, leftCount)
            .equals(rightChunk.subarray(0, rightCount))
        ) {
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
 * The files at `relative`, a path in `dir`, as paths relative to `dir`: none for a missing path or a path below a file, the path for a file or a
 * symbolic link, and else each file of the folder ({@link filesIn}). A path that it cannot read is one entry `<path>/`, so it blocks.
 *
 * @param dir - The folder that holds the path.
 * @param relative - The path to list, relative to `dir`.
 * @returns The files at the path, relative to `dir`.
 */
const filesAt = (dir: string, relative: string): string[] => {
  try {
    const stat = lstatSync(path.join(dir, relative), { throwIfNoEntry: false });

    if (!stat) {
      return [];
    }

    return stat.isDirectory() ? filesIn(dir, `${relative}/`) : [relative];
  } catch (error) {
    // SAFETY: node:fs throws a Node error, which has an optional string `code`.
    return (error as NodeJS.ErrnoException).code === "ENOTDIR"
      ? []
      : [`${relative}/`];
  }
};

/**
 * The files of the submodule folders that are not initialized: each folder that a submodule entry of the index of `dir`, or of a submodule in `subs`, names.
 *
 * @param dir - The folder of the worktree.
 * @param subs - The paths of the initialized submodules, relative to `dir`.
 * @returns The files in the submodule folders that are not initialized, relative to `dir`.
 */
const uninitializedFiles = async (
  dir: string,
  subs: string[]
): Promise<string[]> => {
  const linksIn = async (sub: string): Promise<string[]> => {
    const links = await gitlinks(path.join(dir, sub));

    return links.map((link) => path.posix.join(sub, link));
  };

  const links = await Promise.all(["", ...subs].map(linksIn));

  return links
    .flat()
    .filter((link) => !subs.includes(link))
    .flatMap((link) => filesAt(dir, link));
};

/**
 * The commit that the commit `revision` of the submodule folder `<main>/<parent>` records for `sub`, a path relative to `main`. Null when `revision`
 * gives null, and when the recorded commit is in the history of no ref and not of `HEAD` of the submodule folder `<main>/<sub>`.
 *
 * @param main - The folder of the main checkout.
 * @param parent - The path of the parent submodule folder, relative to `main`.
 * @param revision - The commit of the parent that records the submodule, or null.
 * @param sub - The path of the submodule, relative to `main`.
 * @returns The recorded commit of the submodule, or null.
 */
const recordedUnder = async (
  main: string,
  parent: string,
  revision: Promise<string | null>,
  sub: string
): Promise<string | null> => {
  const commit = await revision;

  return commit === null
    ? null
    : await recordedSubmoduleCommit(
        path.join(main, parent),
        commit,
        path.relative(parent, sub)
      );
};

/**
 * For each submodule in `subs`, the commit that the main checkout `main` records for it. `HEAD` of `main` records it for a top submodule. For a
 * nested submodule, the commit of its parent records it, and that parent is the first initialized submodule above it. A submodule gets null
 * when the submodule folder of `main` does not hold that commit, or when its parent has no commit.
 *
 * @param subs - The paths of the submodules, parents before nested submodules.
 * @param main - The folder of the main checkout.
 * @returns A map from each submodule path to the recorded commit, or null.
 */
const retainedCommits = (
  subs: string[],
  main: string
): Map<string, Promise<string | null>> => {
  const retained = new Map<string, Promise<string | null>>();

  for (const sub of subs) {
    let parent = path.dirname(sub);

    while (parent !== "." && !retained.has(parent)) {
      parent = path.dirname(parent);
    }

    retained.set(
      sub,
      recordedUnder(
        main,
        parent,
        retained.get(parent) ?? Promise.resolve("HEAD"),
        sub
      )
    );
  }

  return retained;
};

/** The entries of {@link ownCommitsIn}, and `fetched`: true when the fetch of `origin` in the checkout did not fail. */
interface OwnCommits {
  entries: string[];
  fetched: boolean;
}

/**
 * The entries of the work that only the git folder of the checkout at `dir` holds: `unpushed <commit>` for each commit that no remote branch holds,
 * then `stash <commit>` for each stash entry, less each commit that the main checkout `main` holds ({@link heldCommits}). The commits are those of
 * its `HEAD`, branches and tags, and of its remote branches before it fetches `origin` with `--prune`: a commit that only a remote branch of the
 * checkout held, and that `origin` does not hold after that fetch, counts, also when `origin` deleted the branch. When the fetch fails, the remote
 * branches stay as they are. The checkout opened as a copy of the main checkout, so it starts with the commits and stash entries of the main
 * checkout, and none of them counts.
 *
 * @param dir - The folder of the checkout.
 * @param main - The folder of the main checkout.
 * @returns The entries of the own work of the checkout, and `fetched`, true when the fetch of `origin` did not fail.
 */
const ownCommitsIn = async (dir: string, main: string): Promise<OwnCommits> => {
  const tips = await remoteTips(dir);
  const fetchWarning = await fetchOrigin(dir, true);

  const [commits, stashes] = await Promise.all([
    commitsOffRemotes(dir, tips),
    stashCommits(dir),
  ]);

  const held = await heldCommits(
    main,
    [...commits, ...stashes].map((commit) => commit.hash)
  );

  const own = (label: string, list: CommitId[]): string[] => {
    const entries: string[] = [];

    for (const commit of list) {
      if (!held.has(commit.hash)) {
        entries.push(`${label} ${commit.short}`);
      }
    }

    return entries;
  };

  return {
    entries: [...own("unpushed", commits), ...own("stash", stashes)],
    fetched: fetchWarning === null,
  };
};

/**
 * The changes of the worktree at `dir`, then the entries of `own`, the work of a checkout ({@link ownCommitsIn}) or null for a linked worktree,
 * then for each submodule in `subs` its changes and the commits that no remote branch holds. A commit in the history of the commit that `main`
 * records does not count when the history of a ref of the submodule folder of `main` holds that recorded commit and the submodule folder of `dir`
 * holds it.
 *
 * @param dir - The folder of the worktree.
 * @param subs - The paths of the submodules, relative to `dir`.
 * @param main - The folder of the main checkout.
 * @param own - The work of a checkout, or null for a linked worktree.
 * @returns The change entries of the worktree, the checkout and the submodules.
 */
const changesIn = async (
  dir: string,
  subs: string[],
  main: string,
  own: Promise<OwnCommits> | null
): Promise<string[]> => {
  const [changed, found, nested] = await Promise.all([
    dirtyFiles(dir),
    own ?? { entries: [] },
    Promise.all(
      [...retainedCommits(subs, main)].map(async ([sub, retained]) => {
        const subDir = path.join(dir, sub);

        const kept = [await retained].filter(
          (commit): commit is string => commit !== null
        );

        const [files, subCommits] = await Promise.all([
          dirtyFiles(subDir),
          unpushedCommits(subDir, kept),
        ]);

        return [
          ...files.map((file) => `${sub}: ${file}`),
          ...subCommits.map((commit) => `${sub}: unpushed ${commit}`),
        ];
      })
    ),
  ]);

  return [...changed, ...found.entries, ...nested.flat()];
};

/**
 * The hard-to-rebuild files of the worktree at `dir` and of each submodule in `subs`, as paths relative to `dir`. `ignored` holds the ignored
 * entries ({@link ignoredEntries}) less those with a segment in `segments` or a name that ends in `.tsbuildinfo`. `uninitialized` holds the
 * files in each submodule folder that is not initialized, which no git listing sees.
 *
 * @param dir - The folder of the worktree.
 * @param subs - The paths of the submodules, relative to `dir`.
 * @param segments - The path segments of ignored entries that a build can make again.
 * @returns The `ignored` and `uninitialized` files, relative to `dir`.
 */
const hardToRebuildIn = async (
  dir: string,
  subs: string[],
  segments: readonly string[]
): Promise<{ ignored: string[]; uninitialized: string[] }> => {
  const ignoredIn = async (sub: string): Promise<string[]> => {
    const files = await ignoredEntries(path.join(dir, sub), segments);

    return files.map((file) => `${sub}/${file}`);
  };

  const [own, nested, uninitialized] = await Promise.all([
    ignoredEntries(dir, segments),
    Promise.all(subs.map(ignoredIn)),
    uninitializedFiles(dir, subs),
  ]);

  return {
    ignored: [...own, ...nested.flat()].filter(
      (file) => !file.endsWith(".tsbuildinfo")
    ),
    uninitialized,
  };
};

/**
 * Throws `dirty_worktree` when `operation` stops on the work to lose in the worktree at `dir`, submodules at each depth included, and else
 * gives the files to carry.
 *
 * - Relocate stops on changes and on each file in a submodule folder that is not initialized. It carries each hard-to-rebuild ignored entry.
 * - Teardown stops on changes and on each hard-to-rebuild file, ignored or in a submodule folder that is not initialized, unless the file at the
 *   same path in `main` has the same bytes. It carries none. For a checkout, it also stops on the commits and stash entries of the checkout
 *   alone ({@link ownCommitsIn}).
 *
 * `main` is the main checkout of `dir`. The commit that its `HEAD` records for a submodule, and each ancestor of it, is not work to lose by
 * the rule of {@link changesIn}. The guard writes nothing to `main`. `rebuildable` holds the path segments that the options file adds to
 * {@link REBUILDABLE} for the repository, for ignored entries only.
 *
 * The error holds `changes`, `hardToRebuild` and `files`. `changes` holds the `git status --porcelain` lines, then the entries of a checkout,
 * then the `<sub>: <line>` and `<sub>: unpushed <commit>` entries of each submodule. `hardToRebuild` holds the blocking files, relative to `dir`.
 * `files` holds the changes, then a `!! <path>` entry for each blocking file.
 *
 * @param dir - The folder of the worktree to check.
 * @param operation - The operation that the guard can stop.
 * @param main - The folder of the main checkout of `dir`.
 * @param rebuildable - The path segments that the options file adds to `REBUILDABLE`.
 * @returns The files that relocate carries, relative to `dir`.
 */
export const guardWorkToLose = async (
  dir: string,
  operation: Guarded,
  main: string,
  rebuildable: readonly string[]
): Promise<string[]> => {
  const kind = operation === "recreating" ? null : operation.removing;
  const subs = await submodules(dir);
  const own = kind === "checkout" ? ownCommitsIn(dir, main) : null;

  const [changes, found] = await Promise.all([
    changesIn(dir, subs, main, own),
    hardToRebuildIn(dir, subs, [...REBUILDABLE, ...rebuildable]),
  ]);

  const {
    blocking,
    carried,
    doing,
  }: { blocking: string[]; carried: string[]; doing: string } =
    kind === null
      ? {
          blocking: found.uninitialized,
          carried: found.ignored,
          doing: "recreating",
        }
      : {
          blocking: [...found.ignored, ...found.uninitialized].filter(
            (file) => !sameFile(path.join(dir, file), path.join(main, file))
          ),
          carried: [],
          doing: REMOVING[kind],
        };

  const lost = [...changes, ...blocking.map((file) => `!! ${file}`)];

  if (lost.length > 0) {
    throw new CliError(
      "dirty_worktree",
      `${dir} has work that ${doing} it would lose`,
      { changes, existing: dir, files: lost, hardToRebuild: blocking }
    );
  }

  return carried;
};

/**
 * Throws `dirty_worktree` when the checkout at `dir` has work to lose: changes, commits or stash entries that only the checkout holds, or
 * submodule changes. `main` is the main checkout of `dir`. Ignored files do not count, because the checkout keeps them. The error has the fields
 * that teardown gives, with an empty `hardToRebuild`. Gives true when its fetch of `origin` in the checkout did not fail ({@link ownCommitsIn}).
 *
 * @param dir - The folder of the checkout to check.
 * @param main - The folder of the main checkout of `dir`.
 * @returns True when the fetch of `origin` in the checkout did not fail.
 */
export const guardCheckoutToFinish = async (
  dir: string,
  main: string
): Promise<boolean> => {
  const subs = await submodules(dir);
  const own = ownCommitsIn(dir, main);
  const changes = await changesIn(dir, subs, main, own);

  if (changes.length > 0) {
    throw new CliError(
      "dirty_worktree",
      `${dir} has work that finishing it would lose`,
      { changes, existing: dir, files: changes, hardToRebuild: [] }
    );
  }

  const { fetched } = await own;

  return fetched;
};
