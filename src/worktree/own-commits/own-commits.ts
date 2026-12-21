import path from "node:path";

import { allDone } from "@/core/proc/proc.ts";
import {
  commitsOffRemotes,
  heldCommits,
  remoteTips,
  stashCommits,
} from "@/git/commits/history.ts";
import type { CommitId } from "@/git/commits/history.ts";
import { fetchOrigin } from "@/git/git.ts";
import {
  gitlinks,
  recordedSubmoduleCommit,
} from "@/git/submodules/gitlinks/gitlinks.ts";
import { filesAt } from "@/worktree/own-commits/same-file.ts";

/**
 * The files in each submodule folder of `dir` that is not initialized. A submodule entry of the index of `dir` (`links`), or of an initialized
 * submodule, names such a folder.
 *
 * @param dir - The folder of the worktree.
 * @param subs - The initialized submodules of `dir`, relative to `dir`.
 * @param links - The submodule entries of the index of `dir`.
 * @returns The files, relative to `dir`.
 */
export const uninitializedFiles = async (
  dir: string,
  subs: string[],
  links: string[]
) => {
  const linksIn = async (sub: string) => {
    const found = await gitlinks(path.join(dir, sub));

    return found.map((link) => path.posix.join(sub, link));
  };

  const nested = await Promise.all(subs.map(linksIn));

  return [...links, ...nested.flat()]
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

/**
 * The commit that `main` records for each submodule: `HEAD` of `main` for a top submodule, else the commit of its first initialized parent.
 *
 * @param subs - The initialized submodules, relative to the worktree, parents first.
 * @param main - The folder of the main checkout.
 * @returns A map from each submodule to its recorded commit, or to null when no commit is recorded.
 */
export const retainedCommits = (subs: string[], main: string) => {
  const retained = new Map<string, Promise<string | null>>();

  for (const sub of subs) {
    const folders = path.dirname(sub).split("/");

    const parent =
      folders
        .map((_, index) => path.join(...folders.slice(0, index + 1)))
        .findLast((folder) => retained.has(folder)) ?? "";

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

/**
 * Fetches `origin` in the checkout at `dir` with `--prune` when `online`, then gives the commits and stash entries that only the checkout
 * holds, and the `fetch failed:` warning of the fetch, else null. A commit that `main` holds does not count. A commit that only a remote branch
 * held before the fetch counts when `origin` no longer holds it. The reads before the fetch start before `main` is known. The fetch waits for it.
 */
export const ownCommitsIn = async (
  dir: string,
  main: string | Promise<string>,
  online = true
) => {
  const [tips, stashes, root] = await allDone([
    remoteTips(dir),
    stashCommits(dir),
    main,
  ]);

  const fetchWarning = online ? await fetchOrigin(dir, true) : null;
  const commits = await commitsOffRemotes(dir, tips);

  const held = await heldCommits(
    root,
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
    fetchWarning,
  };
};
