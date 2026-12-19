import { constants, cpSync, lstatSync, rmSync } from "node:fs";
import path from "node:path";

import { CliError } from "@/core/proc/proc.ts";
import { gitRun, gitMust, gitSucceeds, lines } from "@/git/git.ts";

const gitmodulesPaths = async (top: string, base: string) => {
  const result = await gitRun(
    top,
    "config",
    "-z",
    "-f",
    path.join(base, ".gitmodules"),
    "--get-regexp",
    String.raw`^submodule\..*\.path$`
  );

  return result.stdout
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(entry.indexOf("\n") + 1));
};

const brokenGitfilesUnder = async (top: string, base: string) => {
  const subs = await gitmodulesPaths(top, base);

  const found = await Promise.all(
    subs.map(async (sub) => {
      const subDir = path.join(base, sub);
      const gitfile = path.join(subDir, ".git");

      const broken =
        lstatSync(gitfile, { throwIfNoEntry: false })?.isFile() === true &&
        !(await gitSucceeds(subDir, "rev-parse", "--git-dir"));

      const nested: string[] = await brokenGitfilesUnder(top, subDir);

      return [...(broken ? [gitfile] : []), ...nested];
    })
  );

  return found.flat();
};

const brokenSubmoduleGitfiles = async (dir: string) =>
  await brokenGitfilesUnder(dir, dir);

const repairClonedSubmodules = async (root: string, dir: string) => {
  const broken = await brokenSubmoduleGitfiles(dir);

  if (broken.length === 0) {
    return [];
  }

  try {
    const [from, to] = await Promise.all(
      [root, dir].map(
        async (checkout) =>
          await gitMust(
            checkout,
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "modules"
          )
      )
    );

    cpSync(from.trim(), to.trim(), {
      mode: constants.COPYFILE_FICLONE,
      recursive: true,
    });
  } catch (error) {
    // SAFETY: the git step throws a CliError, and the copy throws an Error from node:fs.
    return [`submodule repair failed: ${(error as Error).message}`];
  }

  for (const gitfile of broken) {
    rmSync(gitfile);
  }

  return [];
};

/**
 * Updates the submodules of the worktree at `dir`. `root` is the main checkout of the worktree. It repairs the `.git` files that omp clone
 * mode copied, then runs `git submodule update --init --recursive`. It gives the warnings in the sequence of the steps: the repair warning
 * first, then the update warning.
 *
 * The repair finds the submodule `.git` files at each depth that point to no git directory. It reads the submodule paths from the
 * `.gitmodules` files, so it also finds a submodule in a submodule with a broken `.git` file. It copies the submodule git directories of the
 * main checkout (`.git/modules`) into the git directory of the worktree, copy-on-write where the file system can, then removes each broken
 * `.git` file. When the copy fails, the `.git` files stay and a `submodule repair failed:` warning tells why.
 *
 * @param root - The path of the main checkout of the worktree.
 * @param dir - The directory of the worktree.
 * @returns The warnings of the repair and update steps.
 */
export const updateSubmodules = async (root: string, dir: string) => {
  const warnings = await repairClonedSubmodules(root, dir);

  const result = await gitRun(
    dir,
    "submodule",
    "update",
    "--init",
    "--recursive"
  );

  return result.status === 0
    ? warnings
    : [...warnings, `submodule update failed: ${result.stderr.trim()}`];
};

/**
 * The paths of the initialized submodules of the worktree at `dir`, at each depth, relative to `dir`. A submodule comes before the submodules in it.
 *
 * @param dir - The directory of the worktree.
 * @returns The submodule paths, relative to `dir`.
 */
export const submodules = async (dir: string) =>
  lines(
    await gitMust(
      dir,
      "submodule",
      "foreach",
      "--quiet",
      "--recursive",
      'printf "%s\\n" "$displaypath"'
    )
  );

/**
 * The paths of the submodule entries (mode `160000`) in the index of the worktree at `dir`, once each, relative to `dir`. Throws `git_failed`
 * for a path that is not valid UTF-8, because the decoded name points to no folder.
 *
 * @param dir - The directory of the worktree.
 * @returns The paths of the submodule entries, relative to `dir`.
 */
export const gitlinks = async (dir: string) => {
  const output = await gitMust(dir, "ls-files", "-z", "--stage");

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
  const result = await gitRun(
    dir,
    "ls-tree",
    "--format=%(objectname)",
    revision,
    "--",
    sub
  );

  const commit = result.stdout.trim();

  const unreached = await gitRun(
    path.join(dir, sub),
    "rev-list",
    "-n",
    "1",
    commit,
    "--not",
    "--all"
  );

  return unreached.status === 0 && unreached.stdout === "" ? commit : null;
};
