import { CliError, tool } from "@/core/proc/proc.ts";
import type { RunResult } from "@/core/proc/proc.ts";

/** Runs git, whose failure is `git_failed`. Each call starts with `-C <dir>`, so git reports a missing folder in its own words. */
export const git = tool("git", "git_failed");

/** The lines of `output` that are not empty. */
export const lines = (output: string) =>
  output.split("\n").filter((line) => line !== "");

/** The standard error of `result` without the end spaces when it failed, else null. */
export const errorOf = (result: RunResult) =>
  result.status === 0 ? null : result.stderr.trim();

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
 * Tells if a fetch with the refspecs `specs` writes `ref`. A refspec writes `ref` when the text after its `:` is `ref`, or a pattern with one
 * `*` that `ref` matches. It gives false when a refspec starts with `^`, which keeps refs out of the fetch.
 */
export const fetchesRef = (specs: readonly string[], ref: string) =>
  specs.every((spec) => !spec.startsWith("^")) &&
  specs.some((spec) => writesRef(spec, ref));

/** Tells if a fetch of `origin` in the repository at `dir` writes `ref`, by the refspecs of `remote.origin.fetch` ({@link fetchesRef}). */
export const originFetches = async (dir: string, ref: string) => {
  const config = await git.run([
    "-C",
    dir,
    "config",
    "--get-all",
    "remote.origin.fetch",
  ]);

  return fetchesRef(lines(config.stdout), ref);
};

/** Tells if `ref` names an object in the repository at `dir`. */
export const hasRef = async (dir: string, ref: string) =>
  await git.ok(["-C", dir, "rev-parse", "--verify", "--quiet", ref]);

/** Tells if `commit` is an ancestor of `of` in the repository at `dir`, or the same commit. */
export const isAncestor = async (dir: string, commit: string, of: string) =>
  await git.ok(["-C", dir, "merge-base", "--is-ancestor", commit, of]);

/** Throws `bad_args` when `branch` is not a valid branch name for the repository at `dir`. */
export const requireBranchName = async (dir: string, branch: string) => {
  if (!(await git.ok(["-C", dir, "check-ref-format", "--branch", branch]))) {
    throw new CliError("bad_args", `bad branch name ${branch}`);
  }
};

/** The branch checked out at `dir`, or null for a detached `HEAD`. A tag of the same name does not change it. */
export const currentBranch = async (dir: string) => {
  const result = await git.run(["-C", dir, "symbolic-ref", "-q", "HEAD"]);
  const ref = result.stdout.trim();

  return ref === "" ? null : ref.slice("refs/heads/".length);
};

/** The full hash of the commit that `rev` names in the repository at `dir`. Throws `git_failed` when it names no commit. */
export const commitOf = async (dir: string, rev: string) => {
  const stdout = await git.must([
    "-C",
    dir,
    "rev-parse",
    "--verify",
    `${rev}^{commit}`,
  ]);

  return stdout.trim();
};

/** The full hash of the commit that `rev` names in the repository at `dir`, or null when it names no commit. */
export const commitIfAny = async (dir: string, rev: string) => {
  const result = await git.run([
    "-C",
    dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `${rev}^{commit}`,
  ]);

  return result.status === 0 ? result.stdout.trim() : null;
};

/**
 * Fetches `origin` in the repository at `root`, with `--prune` when `prune` is true. Gives a warning that starts with `fetch failed:` when
 * the fetch fails, else null.
 */
export const fetchOrigin = async (root: string, prune: boolean) => {
  const flags = prune ? ["--prune"] : [];

  const error = errorOf(
    await git.run(["-C", root, "fetch", ...flags, "origin"])
  );

  return error === null ? null : `fetch failed: ${error}`;
};
