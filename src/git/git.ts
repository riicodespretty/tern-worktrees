import { CliError, must, run } from "@/core/proc/proc.ts";
import type { RunOptions } from "@/core/proc/proc.ts";

/**
 * Runs `git -C <dir> <args>`, waits for it to exit, and returns its exit status, standard output and standard error. It does not throw when git fails.
 *
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns The exit status, standard output and standard error of git.
 */
export const gitRun = async (dir: string, ...args: string[]) =>
  await run(["git", "-C", dir, ...args]);

/**
 * Like {@link gitMust}, but runs git with `opts`: the env vars that git gets and the text that it reads on its standard input. Pass `undefined` for the defaults.
 *
 * @param opts - The env vars and standard input for git, or `undefined` for the defaults.
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns The standard output of git.
 */
export const gitMustWith = async (
  opts: RunOptions | undefined,
  dir: string,
  ...args: string[]
) => await must(["git", "-C", dir, ...args], "git_failed", opts);

/**
 * Runs `git -C <dir> <args>` and returns its standard output. Throws `git_failed` when git exits with a status other than 0.
 *
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns The standard output of git.
 */
export const gitMust = async (dir: string, ...args: string[]) =>
  await gitMustWith(undefined, dir, ...args);

/**
 * Tells if `git -C <dir> <args>` exits with status 0.
 *
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns True when git exits with status 0.
 */
export const gitSucceeds = async (dir: string, ...args: string[]) => {
  const result = await gitRun(dir, ...args);

  return result.status === 0;
};

/**
 * Tells if `ref` names an object in the repository at `dir`.
 *
 * @param dir - The directory of the repository.
 * @param ref - The ref to look for.
 * @returns True when `ref` names an object in the repository.
 */
export const hasRef = async (dir: string, ref: string) =>
  await gitSucceeds(dir, "rev-parse", "--verify", "--quiet", ref);

/**
 * The lines of `output` that are not empty.
 *
 * @param output - The text that git printed.
 * @returns Each line that is not empty.
 */
export const lines = (output: string) =>
  output.split("\n").filter((line) => line !== "");

const writesRef = (spec: string, ref: string) => {
  const [, destination] = spec.split(":");

  if (!destination) {
    return false;
  }

  const [head, tail] = destination.split("*");

  return tail === undefined
    ? head === ref
    : ref.length >= head.length + tail.length &&
        ref.startsWith(head) &&
        ref.endsWith(tail);
};

/**
 * Tells if a fetch of `origin` in the repository at `dir` writes the ref `ref`: a fetch refspec of `remote.origin.fetch` has `ref` as its
 * destination. It gives false when a refspec starts with `^`, which keeps refs out of the fetch, and when `origin` has no fetch refspec.
 * The destination is the text after the `:` of a refspec. A refspec writes `ref` when its destination is `ref`, or is a pattern with one `*`
 * that `ref` matches, where the `*` can stand for no text. A refspec with no `:` has no destination, so it writes no ref.
 *
 * @param dir - The directory of the repository.
 * @param ref - The ref that the fetch can write.
 * @returns True when a fetch of `origin` writes `ref`.
 */
export const originFetches = async (dir: string, ref: string) => {
  const config = await gitRun(
    dir,
    "config",
    "--get-all",
    "remote.origin.fetch"
  );

  const specs = lines(config.stdout);

  return (
    specs.every((spec) => !spec.startsWith("^")) &&
    specs.some((spec) => writesRef(spec, ref))
  );
};

/**
 * Tells if `commit` is an ancestor of `of` in the repository at `dir`, or the same commit.
 *
 * @param dir - The directory of the repository.
 * @param commit - The commit that can be the ancestor.
 * @param of - The commit that can be the descendant.
 * @returns True when `commit` is an ancestor of `of` or the same commit.
 */
export const isAncestor = async (dir: string, commit: string, of: string) =>
  await gitSucceeds(dir, "merge-base", "--is-ancestor", commit, of);

/**
 * Throws `bad_args` when `branch` is not a valid branch name for the repository at `dir`.
 *
 * @param dir - The directory of the repository.
 * @param branch - The branch name to check.
 */
export const requireBranchName = async (dir: string, branch: string) => {
  if (!(await gitSucceeds(dir, "check-ref-format", "--branch", branch))) {
    throw new CliError("bad_args", `bad branch name ${branch}`);
  }
};

/**
 * The branch checked out at `dir`, or null when `dir` has a detached `HEAD`. A tag of the same name does not change it.
 *
 * @param dir - The directory of the checkout.
 * @returns The name of the branch, or null for a detached `HEAD`.
 */
export const currentBranch = async (dir: string) => {
  const result = await gitRun(dir, "symbolic-ref", "-q", "HEAD");
  const ref = result.stdout.trim();

  return ref === "" ? null : ref.slice("refs/heads/".length);
};

/**
 * The commit that `rev` names in the repository at `dir`. Throws `git_failed` when it names no commit.
 *
 * @param dir - The directory of the repository.
 * @param rev - The revision that names the commit.
 * @returns The full hash of the commit.
 */
export const commitOf = async (dir: string, rev: string) => {
  const stdout = await gitMust(dir, "rev-parse", "--verify", `${rev}^{commit}`);

  return stdout.trim();
};

/**
 * The commit that `rev` names in the repository at `dir`, or null when it names no commit.
 *
 * @param dir - The directory of the repository.
 * @param rev - The revision that names the commit.
 * @returns The full hash of the commit, or null.
 */
export const commitIfAny = async (dir: string, rev: string) => {
  const result = await gitRun(
    dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `${rev}^{commit}`
  );

  return result.status === 0 ? result.stdout.trim() : null;
};

/**
 * Fetches `origin` in the repository at `root`. When `prune` is true, it also removes the tracking branches of the branches that `origin` deleted.
 * Returns a warning that starts with `fetch failed:` when the fetch fails, else null.
 *
 * @param root - The directory of the repository.
 * @param prune - True to remove the tracking branches of deleted branches.
 * @returns A `fetch failed:` warning, or null when the fetch succeeds.
 */
export const fetchOrigin = async (root: string, prune: boolean) => {
  const result = await gitRun(
    root,
    "fetch",
    ...(prune ? ["--prune"] : []),
    "origin"
  );

  return result.status === 0 ? null : `fetch failed: ${result.stderr.trim()}`;
};
