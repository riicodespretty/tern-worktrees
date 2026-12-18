import { CliError, must, run } from "@/core/proc.ts";
import type { RunOptions, RunResult } from "@/core/proc.ts";
import { filesIn, hasSegmentIn } from "@/git/folder-files.ts";

/** One entry of `git worktree list`. `locked` holds the text of the lock, empty when the lock has no text, or null when the worktree has no lock. */
export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  main: boolean;
  locked: string | null;
  prunable: boolean;
}

/**
 * Runs `git -C <dir> <args>`, waits for it to exit, and returns its exit status, standard output and standard error. It does not throw when git fails.
 *
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns The exit status, standard output and standard error of git.
 */
export const gitRun = async (
  dir: string,
  ...args: string[]
): Promise<RunResult> => await run(["git", "-C", dir, ...args]);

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
): Promise<string> =>
  await must(["git", "-C", dir, ...args], "git_failed", opts);

/**
 * Runs `git -C <dir> <args>` and returns its standard output. Throws `git_failed` when git exits with a status other than 0.
 *
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns The standard output of git.
 */
export const gitMust = async (
  dir: string,
  ...args: string[]
): Promise<string> => await gitMustWith(undefined, dir, ...args);

/**
 * Tells if `git -C <dir> <args>` exits with status 0.
 *
 * @param dir - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <dir>`.
 * @returns True when git exits with status 0.
 */
export const gitSucceeds = async (
  dir: string,
  ...args: string[]
): Promise<boolean> => {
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
export const hasRef = async (dir: string, ref: string): Promise<boolean> =>
  await gitSucceeds(dir, "rev-parse", "--verify", "--quiet", ref);

/**
 * The lines of `output` that are not empty.
 *
 * @param output - The text that git printed.
 * @returns Each line that is not empty.
 */
export const lines = (output: string): string[] =>
  output.split("\n").filter((line) => line !== "");

/**
 * Tells if the fetch refspec `spec` writes the ref `ref`: its destination, the text after its `:`, is `ref`, or is a pattern with one `*` that
 * `ref` matches. The `*` can stand for no text. A refspec with no `:` has no destination, so it writes no ref.
 *
 * @param spec - The fetch refspec.
 * @param ref - The ref to match against the destination of the refspec.
 * @returns True when the refspec writes `ref`.
 */
const writesRef = (spec: string, ref: string): boolean => {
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
 *
 * @param dir - The directory of the repository.
 * @param ref - The ref that the fetch can write.
 * @returns True when a fetch of `origin` writes `ref`.
 */
export const originFetches = async (
  dir: string,
  ref: string
): Promise<boolean> => {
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
export const isAncestor = async (
  dir: string,
  commit: string,
  of: string
): Promise<boolean> =>
  await gitSucceeds(dir, "merge-base", "--is-ancestor", commit, of);

/**
 * Throws `bad_args` when `branch` is not a valid branch name for the repository at `dir`.
 *
 * @param dir - The directory of the repository.
 * @param branch - The branch name to check.
 */
export const requireBranchName = async (
  dir: string,
  branch: string
): Promise<void> => {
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
export const currentBranch = async (dir: string): Promise<string | null> => {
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
export const commitOf = async (dir: string, rev: string): Promise<string> => {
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
export const commitIfAny = async (
  dir: string,
  rev: string
): Promise<string | null> => {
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
export const fetchOrigin = async (
  root: string,
  prune: boolean
): Promise<string | null> => {
  const result = await gitRun(
    root,
    "fetch",
    ...(prune ? ["--prune"] : []),
    "origin"
  );

  return result.status === 0 ? null : `fetch failed: ${result.stderr.trim()}`;
};

const parseWorktree = (
  record: string,
  index: number,
  root: string
): Worktree => {
  const [first, ...fields] = record.split("\0");
  const main = index === 0;

  const worktree: Worktree = {
    main,
    branch: null,
    head: "",
    locked: null,
    path: main ? root : first.slice("worktree ".length),
    prunable: false,
  };

  for (const field of fields) {
    const [key] = field.split(" ");
    const value = field.slice(key.length + 1);

    if (key === "HEAD") {
      worktree.head = value;
    } else if (key === "branch") {
      worktree.branch = value.slice("refs/heads/".length);
    } else if (key === "locked") {
      worktree.locked = value;
    } else if (key === "prunable") {
      worktree.prunable = true;
    }
  }

  return worktree;
};

/**
 * All worktrees of the repository at `root`, with the main checkout first. The entry of the main checkout always has the path `root`, because
 * git gives the path of the git folder for a main checkout that keeps its git folder elsewhere.
 *
 * @param root - The path of the main checkout.
 * @returns The worktrees, with the main checkout first.
 */
export const worktrees = async (root: string): Promise<Worktree[]> => {
  const output = await gitMust(root, "worktree", "list", "--porcelain", "-z");

  return output
    .split("\0\0")
    .filter((record) => record !== "")
    .map((record, index) => parseWorktree(record, index, root));
};

const statusArgs = (ignoreSubmodules: "all" | "none"): string[] => [
  "status",
  "--porcelain",
  "--untracked-files=all",
  `--ignore-submodules=${ignoreSubmodules}`,
];

/**
 * The `git status --porcelain` lines of the worktree at `dir`, submodule changes included. It lists each file that git does not track,
 * also when `status.showUntrackedFiles` hides them.
 *
 * @param dir - The directory of the worktree.
 * @returns The `git status --porcelain` lines.
 */
export const dirtyFiles = async (dir: string): Promise<string[]> =>
  lines(await gitMust(dir, ...statusArgs("none")));

/** The number of changed files of the worktree at `dir`, and `error`, the git error when git cannot count them, else null. */
export interface ChangedCount {
  count: number;
  error: string | null;
}

/**
 * Counts the files that {@link dirtyFiles} lists, without a throw. When git fails, for example on a submodule with a broken `.git` file,
 * `error` holds the git error and the count does not include the submodules. The count is 0 when that fails too.
 *
 * @param dir - The directory of the worktree.
 * @returns The count of changed files and the git error, or null.
 */
export const changedFileCount = async (dir: string): Promise<ChangedCount> => {
  const full = await gitRun(dir, ...statusArgs("none"));

  if (full.status === 0) {
    return { count: lines(full.stdout).length, error: null };
  }

  const outer = await gitRun(dir, ...statusArgs("all"));

  return {
    count: outer.status === 0 ? lines(outer.stdout).length : 0,
    error: full.stderr.trim(),
  };
};

/**
 * The ignored entries of the worktree at `dir`, as paths relative to `dir`: files, symbolic links, and folders that end with `/`. It does not
 * look into submodules, and it skips each path with a segment in `rebuildable`. git gives an ignored folder as one entry without opening
 * it, and this lists the files of the folder ({@link filesIn}). A nested repository, and a folder that it cannot read, stay one folder entry.
 *
 * @param dir - The directory of the worktree.
 * @param rebuildable - The path segments to skip.
 * @returns The ignored entries, relative to `dir`.
 */
export const ignoredEntries = async (
  dir: string,
  rebuildable: readonly string[]
): Promise<string[]> => {
  const output = await gitMust(
    dir,
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory"
  );

  const entries = output
    .split("\0")
    .filter((entry) => entry !== "" && !hasSegmentIn(entry, rebuildable));

  const holdsListedEntries = (folder: string): boolean =>
    entries.some((entry) => entry !== folder && entry.startsWith(folder));

  return entries.flatMap((entry) => {
    if (!entry.endsWith("/")) {
      return [entry];
    }

    return holdsListedEntries(entry) ? [] : filesIn(dir, entry, ...rebuildable);
  });
};
