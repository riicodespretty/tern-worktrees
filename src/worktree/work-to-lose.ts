import { closeSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";

import type { WorktreeKind } from "@/config/paths.ts";
import { CliError } from "@/core/proc/proc.ts";
import {
  commitsOffRemotes,
  heldCommits,
  remoteTips,
  stashCommits,
  unpushedCommits,
} from "@/git/commits/history.ts";
import type { CommitId } from "@/git/commits/history.ts";
import {
  gitlinks,
  recordedSubmoduleCommit,
  submodules,
} from "@/git/commits/submodules.ts";
import { filesIn } from "@/git/folder-files.ts";
import { dirtyFiles, fetchOrigin, ignoredEntries } from "@/git/git.ts";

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

const COMPARE_CHUNK = 64 * 1024;

const readChunk = (fd: number, buffer: Buffer) => {
  let filled = 0;

  for (;;) {
    const count = readSync(fd, buffer, filled, buffer.length - filled, null);

    if (count === 0) {
      return filled;
    }

    filled += count;
  }
};

const notRegularFile = (file: string) => {
  try {
    return !lstatSync(file).isFile();
  } catch {
    return true;
  }
};

const sameFile = (left: string, right: string) => {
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

const filesAt = (dir: string, relative: string) => {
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

const uninitializedFiles = async (dir: string, subs: string[]) => {
  const linksIn = async (sub: string) => {
    const links = await gitlinks(path.join(dir, sub));

    return links.map((link) => path.posix.join(sub, link));
  };

  const links = await Promise.all(["", ...subs].map(linksIn));

  return links
    .flat()
    .filter((link) => !subs.includes(link))
    .flatMap((link) => filesAt(dir, link));
};

const recordedUnder = async (
  main: string,
  parent: string,
  revision: Promise<string | null>,
  sub: string
) => {
  const commit = await revision;

  return commit === null
    ? null
    : await recordedSubmoduleCommit(
        path.join(main, parent),
        commit,
        path.relative(parent, sub)
      );
};

const retainedCommits = (subs: string[], main: string) => {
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

interface OwnCommits {
  entries: string[];
  fetched: boolean;
}

const ownCommitsIn = async (dir: string, main: string) => {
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

  const own = (label: string, list: CommitId[]) => {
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

const changesIn = async (
  dir: string,
  subs: string[],
  main: string,
  own: Promise<OwnCommits> | null
) => {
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

const hardToRebuildIn = async (
  dir: string,
  subs: string[],
  segments: readonly string[]
) => {
  const ignoredIn = async (sub: string) => {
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
 *   alone.
 *
 * `main` is the main checkout of `dir`. The guard writes nothing to `main`. `rebuildable` holds the path segments that the options file adds to
 * {@link REBUILDABLE} for the repository, for ignored entries only.
 *
 * The hard-to-rebuild files are the ignored entries ({@link ignoredEntries}) of the worktree and of each submodule, less those with a segment
 * in the `rebuildable` segments or a name that ends in `.tsbuildinfo`, and the files in each submodule folder that is not initialized, which no
 * git listing sees. Such a folder is one that a submodule entry of the index of `dir`, or of an initialized submodule, names. A path there that
 * the guard cannot read is one entry `<path>/`, so it blocks. The compare with `main` reads two regular files chunk by chunk and stops at the
 * first difference. A path that is missing, that it cannot read, or that is not a regular file is not the same.
 *
 * The commits of a submodule that no remote branch holds count, less the history of the commit that `main` records for the submodule, when
 * the history of a ref of the submodule folder of `main` holds that commit and the submodule folder of `dir` holds it. `HEAD` of `main` records
 * that commit for a top submodule. For a nested submodule, the commit of its first initialized parent records it.
 *
 * The commits and stash entries of a checkout alone are `unpushed <commit>` for each commit of its `HEAD`, branches and tags that no remote
 * branch holds, then `stash <commit>` for each stash entry, less each commit that `main` holds ({@link heldCommits}). The guard fetches
 * `origin` in the checkout with `--prune` first, so a commit that only a remote branch of the checkout held, and that `origin` does not hold
 * after that fetch, counts, also when `origin` deleted the branch. When the fetch fails, the remote branches stay as they are. The checkout
 * opened as a copy of `main`, so it starts with the commits and stash entries of `main`, and none of them counts.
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
) => {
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
 * that teardown gives, with an empty `hardToRebuild`. Gives true when its fetch of `origin` in the checkout did not fail, by the rules of
 * {@link guardWorkToLose} for the commits and stash entries of a checkout alone.
 *
 * @param dir - The folder of the checkout to check.
 * @param main - The folder of the main checkout of `dir`.
 * @returns True when the fetch of `origin` in the checkout did not fail.
 */
export const guardCheckoutToFinish = async (dir: string, main: string) => {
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
