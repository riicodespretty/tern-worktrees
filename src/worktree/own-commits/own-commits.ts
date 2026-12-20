import path from "node:path";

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
 * The files in each submodule folder of `dir` that is not initialized. A submodule entry of the index of `dir`, or of an initialized
 * submodule, names such a folder.
 *
 * @param dir - The folder of the worktree.
 * @param subs - The initialized submodules of `dir`, relative to `dir`.
 * @returns The files, relative to `dir`.
 */
export const uninitializedFiles = async (dir: string, subs: string[]) => {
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

/** The `unpushed <commit>` and `stash <commit>` entries of a checkout alone, and `fetched`, false when the fetch of `origin` failed. */
export interface OwnCommits {
  entries: string[];
  fetched: boolean;
}

/**
 * Fetches `origin` in the checkout at `dir` with `--prune`, then gives the commits and stash entries that only the checkout holds.
 * A commit that `main` holds does not count.
 *
 * @param dir - The folder of the checkout.
 * @param main - The folder of the main checkout of `dir`.
 * @returns The entries of the checkout alone, and if the fetch did not fail.
 */
export const ownCommitsIn = async (dir: string, main: string) => {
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
