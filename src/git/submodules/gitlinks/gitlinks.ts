import path from "node:path";

import { CliError } from "@/core/proc/proc.ts";
import { git } from "@/git/git.ts";

/**
 * The paths of the submodule entries (mode `160000`) in the index of the worktree at `dir`, once each, relative to `dir`. Throws `git_failed`
 * for a path that is not valid UTF-8, because the decoded name points to no folder.
 *
 * @param dir - The directory of the worktree.
 * @returns The paths of the submodule entries, relative to `dir`.
 */
export const gitlinks = async (dir: string) => {
  const output = await git.must(["-C", dir, "ls-files", "-z", "--stage"]);

  const links = output
    .split("\0")
    .filter((entry) => entry.startsWith("160000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));

  if (links.some((link) => link.includes("\uFFFD"))) {
    throw new CliError(
      "git_failed",
      "A path name cannot be decoded as UTF-8 without loss"
    );
  }

  return [...new Set(links)];
};

/**
 * The commit that `revision` of the repository at `dir` records for the submodule `sub`, when it is in the history of a ref or of `HEAD` of the
 * submodule folder `<dir>/<sub>`. Else null: also when that folder holds the commit with no ref on it, because `git gc` can then delete it.
 *
 * @param dir - The directory of the repository.
 * @param revision - The revision that records the submodule commit.
 * @param sub - The path of the submodule, relative to `dir`.
 * @returns The recorded commit, or null.
 */
export const recordedSubmoduleCommit = async (
  dir: string,
  revision: string,
  sub: string
) => {
  const result = await git.run([
    "-C",
    dir,
    "ls-tree",
    "--format=%(objectname)",
    revision,
    "--",
    sub,
  ]);

  const commit = result.stdout.trim();

  const unreached = await git.run([
    "-C",
    path.join(dir, sub),
    "rev-list",
    "-n",
    "1",
    commit,
    "--not",
    "--all",
  ]);

  return unreached.status === 0 && unreached.stdout === "" ? commit : null;
};
