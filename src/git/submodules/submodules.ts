import { constants, cpSync, existsSync, lstatSync, rmSync } from "node:fs";
import path from "node:path";

import { git, lines } from "@/git/git.ts";

/** The values of a `git config -z --get-regexp` output, in which each entry is the key, a line break and the value. */
export const configValues = (output: string) =>
  output
    .split("\0")
    .filter((entry) => entry !== "")
    .map((entry) => entry.slice(entry.indexOf("\n") + 1));

const gitmodulesPaths = async (top: string, base: string) => {
  const result = await git.run([
    "-C",
    top,
    "config",
    "-z",
    "-f",
    path.join(base, ".gitmodules"),
    "--get-regexp",
    String.raw`^submodule\..*\.path$`,
  ]);

  return configValues(result.stdout);
};

const brokenGitfilesUnder = async (top: string, base: string) => {
  const subs = await gitmodulesPaths(top, base);

  const found = await Promise.all(
    subs.map(async (sub) => {
      const subDir = path.join(base, sub);
      const gitfile = path.join(subDir, ".git");

      const broken =
        lstatSync(gitfile, { throwIfNoEntry: false })?.isFile() === true &&
        !(await git.ok(["-C", subDir, "rev-parse", "--git-dir"]));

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
          await git.must([
            "-C",
            checkout,
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "modules",
          ])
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
 * Updates the submodules of the worktree at `dir`, and starts no process when `dir` has no `.gitmodules` file. `root` is the main checkout of the worktree. It repairs the `.git` files that omp clone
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
  if (!existsSync(path.join(dir, ".gitmodules"))) {
    return [];
  }

  const warnings = await repairClonedSubmodules(root, dir);

  const result = await git.run([
    "-C",
    dir,
    "submodule",
    "update",
    "--init",
    "--recursive",
  ]);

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
    await git.must([
      "-C",
      dir,
      "submodule",
      "foreach",
      "--quiet",
      "--recursive",
      'printf "%s\\n" "$displaypath"',
    ])
  );
