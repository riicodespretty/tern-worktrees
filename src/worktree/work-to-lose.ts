import { existsSync } from "node:fs";
import path from "node:path";

import type { WorktreeKind } from "@/config/paths/paths.ts";
import { CliError, allDone } from "@/core/proc/proc.ts";
import { unpushedCommits } from "@/git/commits/history.ts";
import { gitlinks } from "@/git/submodules/gitlinks/gitlinks.ts";
import { submodules } from "@/git/submodules/submodules.ts";
import {
  dirtyFiles,
  ignoredEntries,
  newFiles,
} from "@/git/worktrees/worktrees.ts";
import {
  ownCommitsIn,
  retainedCommits,
  uninitializedFiles,
} from "@/worktree/own-commits/own-commits.ts";
import { sameFile } from "@/worktree/own-commits/same-file.ts";

/** The operation to stop when the worktree has work to lose: `'recreating'` for relocate, or the type of the worktree that teardown removes. */
export type Guarded = "recreating" | WorktreeKind;

/**
 * What {@link readWork} does not read: `offline` does not fetch `origin` in a checkout first, and `top` also skips the submodules, for a
 * worktree that the caller knows has no submodule entry.
 */
export type Scope = "offline" | "top";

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

/**
 * What {@link readWork} finds in a worktree: the `changes`, the hard-to-rebuild files that stop the operation (`blocking`), the files that
 * relocate carries, the submodule entries of its index (`links`), and the warning of the fetch of a checkout, null when it did not fail or did not run.
 * `untrackedDots` is true when teardown found an untracked dot file of the worktree that does not count. A dot file in a submodule does
 * not set it: git refuses a worktree with an initialized submodule before it looks for untracked files, and the retry then passes `--force`.
 */
export interface Work {
  changes: string[];
  blocking: string[];
  carried: string[];
  links: string[];
  fetchWarning: string | null;
  untrackedDots: boolean;
}

const isUntrackedDot = (line: string) =>
  /^\?\? (?:"|.*\/)?\./u.test(line) && !/\/"?$/u.test(line);

const listedRepositories = async (dir: string) => {
  const folders = new Set<string>();

  for (const file of await newFiles(dir)) {
    for (
      let folder = path.dirname(file);
      folder !== ".";
      folder = path.dirname(folder)
    ) {
      folders.add(folder);
    }
  }

  const holds = (folder: string, ...names: string[]) =>
    names.every((name) => existsSync(path.join(dir, folder, name)));

  return [...folders].filter(
    (folder) =>
      holds(folder, ".git") || holds(folder, "HEAD", "objects", "refs")
  );
};

const countedChanges = async (dir: string, teardown: boolean) => {
  const changed = await dirtyFiles(dir);

  const counted = teardown
    ? changed.filter((line) => !isUntrackedDot(line))
    : changed;

  const untrackedDots = counted.length < changed.length;
  const repositories = untrackedDots ? await listedRepositories(dir) : [];

  return {
    changes: [...counted, ...repositories.map((folder) => `?? ${folder}/`)],
    untrackedDots,
  };
};

const submodulesOf = async (dir: string, links: string[]) =>
  links.length === 0 ? [] : await submodules(dir);

const nestedChanges = async (
  dir: string,
  subs: string[],
  main: string,
  teardown: boolean
) => {
  const nested = await Promise.all(
    [...retainedCommits(subs, main)].map(async ([sub, retained]) => {
      const subDir = path.join(dir, sub);

      const kept = [await retained].filter(
        (commit): commit is string => commit !== null
      );

      const [{ changes }, subCommits] = await Promise.all([
        countedChanges(subDir, teardown),
        unpushedCommits(subDir, kept),
      ]);

      return [
        ...changes.map((change) => `${sub}: ${change}`),
        ...subCommits.map((commit) => `${sub}: unpushed ${commit}`),
      ];
    })
  );

  return nested.flat();
};

const readSubmodules = async (
  dir: string,
  root: Promise<string>,
  segments: Promise<readonly string[]>,
  teardown: boolean
) => {
  const links = await gitlinks(dir);
  const subs = await submodulesOf(dir, links);
  const main = await root;

  const ignoredIn = async (sub: string) => {
    const files = await ignoredEntries(path.join(dir, sub), segments);

    return files.map((file) => `${sub}/${file}`);
  };

  const [changes, ignored, uninitialized] = await Promise.all([
    nestedChanges(dir, subs, main, teardown),
    Promise.all(subs.map(ignoredIn)),
    uninitializedFiles(dir, subs, links),
  ]);

  return { ignored: ignored.flat(), changes, links, uninitialized };
};

/**
 * Reads the work to lose in the worktree at `dir` for `operation`, submodules at each depth included, and changes nothing. `main` is the
 * main checkout of `dir`. The reads of `dir` alone start before it is known. `rebuildable` holds the path segments that the options file adds
 * to {@link REBUILDABLE} for the repository.
 *
 * - Relocate stops on changes and on each file in a submodule folder that is not initialized. It carries each hard-to-rebuild ignored entry.
 * - Teardown stops on changes and on each hard-to-rebuild file, ignored or in a submodule folder that is not initialized, unless the file at the
 *   same path in `main` has the same bytes. It carries none. For a checkout, it also stops on the commits and stash entries of the checkout
 *   alone. With no `scope`, it fetches `origin` in the checkout first (see {@link ownCommitsIn}). A dry run reads the remote branches as they are.
 *
 * Teardown does not stop on an untracked file with a path segment that starts with a dot, relative to its submodule. A nested repository
 * counts, even in such a folder. git lists the files of some repositories one by one, for example of a bare one or of a worktree with no
 * record after `git worktree prune`. For that reason, a teardown that drops a file checks the folders of the new files: a folder with a `.git` entry, or
 * with `HEAD`, `objects` and `refs`, adds the entry `?? <folder>/` with its path not quoted. Relocate does stop on such an untracked file.
 *
 * The hard-to-rebuild files are the ignored entries ({@link ignoredEntries}) of the worktree and of each submodule, less those with a segment
 * in the `rebuildable` segments or a name that ends in `.tsbuildinfo`, and the files in each submodule folder that is not initialized, which no
 * git listing sees. A path there that it cannot read is one entry `<path>/`, so it blocks. The compare with `main` reads two regular files
 * chunk by chunk and stops at the first difference.
 *
 * The commits of a submodule that no remote branch holds count, less the history of the commit that `main` records for the submodule, when
 * the history of a ref of the submodule folder of `main` holds that commit and the submodule folder of `dir` holds it. `HEAD` of `main` records
 * that commit for a top submodule. For a nested submodule, the commit of its first initialized parent records it.
 *
 * `changes` holds the `git status --porcelain` lines, then the entries of a checkout, then the `<sub>: <line>` and `<sub>: unpushed <commit>`
 * entries of each submodule. `blocking` and `carried` are relative to `dir`.
 */
export const readWork = async (
  dir: string,
  operation: Guarded,
  main: string | Promise<string>,
  rebuildable: readonly string[] | Promise<readonly string[]>,
  scope?: Scope
) => {
  const kind = operation === "recreating" ? null : operation;
  const root = Promise.resolve(main);
  const teardown = kind !== null;

  const segments = Promise.resolve(rebuildable).then((more) => [
    ...REBUILDABLE,
    ...more,
  ]);

  const [counted, ownIgnored, nested, own, top] = await allDone([
    countedChanges(dir, teardown),
    ignoredEntries(dir, segments),
    scope === "top"
      ? { changes: [], ignored: [], links: [], uninitialized: [] }
      : readSubmodules(dir, root, segments, teardown),
    kind === "checkout" ? ownCommitsIn(dir, root, !scope) : null,
    root,
  ]);

  const ignored = [...ownIgnored, ...nested.ignored].filter(
    (file) => !file.endsWith(".tsbuildinfo")
  );

  const work: Work = {
    blocking:
      kind === null
        ? nested.uninitialized
        : [...ignored, ...nested.uninitialized].filter(
            (file) => !sameFile(path.join(dir, file), path.join(top, file))
          ),
    carried: kind === null ? ignored : [],
    changes: [...counted.changes, ...(own?.entries ?? []), ...nested.changes],
    fetchWarning: own?.fetchWarning ?? null,
    links: nested.links,
    untrackedDots: counted.untrackedDots,
  };

  return work;
};

/**
 * The `dirty_worktree` error for the {@link Work} of the worktree at `dir` that `doing` (for example `removing`) can lose, or null when it
 * has none. The error holds `changes`, `hardToRebuild` (the blocking files) and `files`: the changes, then a `!! <path>` entry for each blocking file.
 */
export const lostWork = (
  dir: string,
  doing: string,
  { blocking, changes }: Pick<Work, "blocking" | "changes">
) => {
  const lost = [...changes, ...blocking.map((file) => `!! ${file}`)];

  return lost.length === 0
    ? null
    : new CliError(
        "dirty_worktree",
        `${dir} has work that ${doing} it would lose`,
        { changes, existing: dir, files: lost, hardToRebuild: blocking }
      );
};

/**
 * Throws the {@link lostWork} error of the worktree at `dir` that relocate recreates ({@link readWork}), and else gives the files that relocate carries.
 */
export const guardWorkToLose = async (
  dir: string,
  main: string,
  rebuildable: readonly string[]
) => {
  const work = await readWork(dir, "recreating", main, rebuildable);
  const error = lostWork(dir, "recreating", work);

  if (error) {
    throw error;
  }

  return work.carried;
};

/**
 * Throws `dirty_worktree` when the checkout at `dir` has work to lose: changes, commits or stash entries that only the checkout holds, or
 * submodule changes. `main` is the main checkout of `dir`. Ignored files do not count, because the checkout keeps them. The error has the fields
 * that teardown reports, with an empty `hardToRebuild`. The commits and stash entries count by the rules of {@link readWork} for a checkout.
 * Returns true when the fetch of `origin` in the checkout did not fail.
 */
export const guardCheckoutToFinish = async (dir: string, main: string) => {
  const subs = await submodulesOf(dir, await gitlinks(dir));

  const [changed, own, nested] = await Promise.all([
    dirtyFiles(dir),
    ownCommitsIn(dir, main),
    nestedChanges(dir, subs, main, false),
  ]);

  const error = lostWork(dir, "finishing", {
    blocking: [],
    changes: [...changed, ...own.entries, ...nested],
  });

  if (error) {
    throw error;
  }

  return own.fetchWarning === null;
};
