import { constants, cpSync, lstatSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";

import { filesIn, hasSegmentIn } from "./folder-files.ts";
import { CliError, must, run } from "./proc.ts";
import type { RunOptions, RunResult } from "./proc.ts";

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

const lines = (output: string): string[] =>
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
 * What `git rev-parse` tells of a directory. A field is undefined where git prints no line for it: each field for a folder in no repository, and
 * `topLevel` where git has no work tree, in a git folder or a bare repository. `bare` is false for a folder in no repository.
 */
interface Layout {
  bare: boolean;
  commonDir: string | undefined;
  gitDir: string | undefined;
  topLevel: string | undefined;
}

/**
 * The {@link Layout} of `dir`. git prints the lines that it can and then stops, so it fails with partial output in a git folder: the exit status tells nothing more.
 *
 * @param dir - The directory that git examines.
 * @returns The layout that `git rev-parse` tells for `dir`.
 */
const layoutAt = async (dir: string): Promise<Layout> => {
  const result = await gitRun(
    dir,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--git-dir",
    "--is-bare-repository",
    "--show-toplevel"
  );

  const [commonDir, gitDir, bare, topLevel] = lines(result.stdout);

  return { bare: bare === "true", commonDir, gitDir, topLevel };
};

/**
 * The main checkout of a {@link Layout}, or null. The rules apply in this order:
 * 1. A folder in no repository, and a bare repository, have none.
 * 2. When the common git folder is `<top>/.git`, the main checkout is `<top>`.
 * 3. A linked worktree, or a folder in a git folder, has the folder above its common git folder when that folder has the name `.git`, else none.
 * 4. A submodule folder has none. Each other folder is in a main checkout that keeps its git folder elsewhere.
 *
 * @returns The path of the main checkout, or null.
 */
const mainCheckoutOf = async ({
  bare,
  commonDir,
  gitDir,
  topLevel,
}: Layout): Promise<string | null> => {
  if (bare || commonDir === undefined) {
    return null;
  }

  if (topLevel !== undefined && commonDir === path.join(topLevel, ".git")) {
    return topLevel;
  }

  if (gitDir !== commonDir || topLevel === undefined) {
    return commonDir.endsWith("/.git") ? path.dirname(commonDir) : null;
  }

  const superproject = await gitRun(
    topLevel,
    "rev-parse",
    "--show-superproject-working-tree"
  );

  return superproject.stdout === "" ? topLevel : null;
};

/**
 * The main checkout of the repository that holds `dir`. Null in three cases: `dir` is not in a repository with a checkout, `dir` is in a bare
 * repository, or `dir` is in a submodule folder.
 *
 * @param dir - A directory in the repository.
 * @returns The path of the main checkout, or null.
 */
export const repoRoot = async (dir: string): Promise<string | null> =>
  await mainCheckoutOf(await layoutAt(dir));

/**
 * Like {@link repoRoot}, but throws `not_a_repo` when `dir` is not in a repository with a checkout.
 *
 * @param dir - A directory in the repository.
 * @returns The path of the main checkout.
 */
export const requireRepoRoot = async (dir: string): Promise<string> => {
  const root = await repoRoot(dir);

  if (root === null) {
    throw new CliError("not_a_repo", `${dir} is not in a git repository`);
  }

  return root;
};

/** The position of a directory in its repository. `main` is the top directory of the main checkout, `linked` is the top directory of a linked worktree, and `inside` is a different directory in the repository. */
export type CheckoutRole = "main" | "linked" | "inside";

/** A directory in a repository with a checkout: `main` is the main checkout, as git reports it. */
export interface Checkout {
  main: string;
  role: CheckoutRole;
}

/**
 * The checkout at `dir`. Null in three cases: `dir` is not in a repository with a checkout, `dir` is in a bare repository, or `dir` is in a
 * submodule folder. It compares real paths.
 *
 * @param dir - The directory to examine.
 * @returns The main checkout and the role of `dir`, or null.
 */
export const checkoutAt = async (dir: string): Promise<Checkout | null> => {
  const layout = await layoutAt(dir);
  const main = await mainCheckoutOf(layout);

  if (main === null) {
    return null;
  }

  const realDir = realpathSync(dir);

  if (layout.topLevel !== realDir) {
    return { main, role: "inside" };
  }

  return { main, role: main === realDir ? "main" : "linked" };
};

/**
 * Like {@link checkoutAt}, but throws `not_a_repo` when `dir` is not in a repository with a checkout.
 *
 * @param dir - The directory to examine.
 * @returns The main checkout and the role of `dir`.
 */
export const requireCheckoutAt = async (dir: string): Promise<Checkout> => {
  const checkout = await checkoutAt(dir);

  if (checkout === null) {
    throw new CliError("not_a_repo", `${dir} is not in a git repository`);
  }

  return checkout;
};

/**
 * Throws `not_managed` when the main checkout `root` keeps its git folder elsewhere than `<root>/.git`. Git then records no path from a
 * linked worktree to `root`, so `list` and `remove` could not find the worktree.
 *
 * @param root - The path of the main checkout.
 */
export const requireLinkable = async (root: string): Promise<void> => {
  const { commonDir } = await layoutAt(root);

  if (commonDir !== path.join(root, ".git")) {
    throw new CliError(
      "not_managed",
      `${root} keeps its git folder at ${commonDir}, so tern-wt could not find a linked worktree of it again`
    );
  }
};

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
 * The submodule paths in the `.gitmodules` file of the folder `base`, relative to `base`. Git runs in `top`.
 *
 * @param top - The directory that git runs in.
 * @param base - The folder that holds the `.gitmodules` file.
 * @returns The submodule paths, relative to `base`.
 */
const gitmodulesPaths = async (
  top: string,
  base: string
): Promise<string[]> => {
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

const brokenGitfilesUnder = async (
  top: string,
  base: string
): Promise<string[]> => {
  const subs = await gitmodulesPaths(top, base);

  const found = await Promise.all(
    subs.map(async (sub) => {
      const subDir = path.join(base, sub);
      const gitfile = path.join(subDir, ".git");

      const broken =
        lstatSync(gitfile, { throwIfNoEntry: false })?.isFile() === true &&
        !(await gitSucceeds(subDir, "rev-parse", "--git-dir"));

      return [
        ...(broken ? [gitfile] : []),
        ...(await brokenGitfilesUnder(top, subDir)),
      ];
    })
  );

  return found.flat();
};

/**
 * The `.git` files of the submodules of the worktree at `dir`, at each depth, that point to no git directory. It reads the submodule paths
 * from the `.gitmodules` files, so it also finds a submodule in a submodule with a broken `.git` file.
 *
 * @param dir - The directory of the worktree.
 * @returns The paths of the broken `.git` files.
 */
const brokenSubmoduleGitfiles = async (dir: string): Promise<string[]> =>
  await brokenGitfilesUnder(dir, dir);

/**
 * Repairs the submodule `.git` files that omp clone mode copied into the worktree at `dir`. This copies the submodule git directories of the
 * main checkout (`.git/modules`) into the git directory of the worktree, copy-on-write where the file system can. Then it removes each broken
 * `.git` file. When the copy fails, the `.git` files stay and a `submodule repair failed:` warning tells why.
 *
 * @param root - The path of the main checkout.
 * @param dir - The directory of the worktree.
 * @returns A `submodule repair failed:` warning when the copy fails, else no warnings.
 */
const repairClonedSubmodules = async (
  root: string,
  dir: string
): Promise<string[]> => {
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
 * @param root - The path of the main checkout of the worktree.
 * @param dir - The directory of the worktree.
 * @returns The warnings of the repair and update steps.
 */
export const updateSubmodules = async (
  root: string,
  dir: string
): Promise<string[]> => {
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
export const submodules = async (dir: string): Promise<string[]> =>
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
export const gitlinks = async (dir: string): Promise<string[]> => {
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
 * Tells if the object store of the repository at `dir` holds `commit`.
 *
 * @param dir - The directory of the repository.
 * @param commit - The commit to look for.
 * @returns True when the object store holds `commit`.
 */
const hasCommit = async (dir: string, commit: string): Promise<boolean> =>
  await gitSucceeds(dir, "cat-file", "-e", `${commit}^{commit}`);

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
): Promise<string | null> => {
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

/**
 * The short hashes of the commits of `HEAD` and of the local branches of the repository at `dir` that no remote branch holds and no commit of
 * `retained` holds. It skips each commit of `retained` that the repository does not hold.
 *
 * @param dir - The directory of the repository.
 * @param retained - The commits that count as kept.
 * @returns The short hashes of the commits that no remote branch holds.
 */
export const unpushedCommits = async (
  dir: string,
  retained: readonly string[]
): Promise<string[]> => {
  const held = await Promise.all(
    retained.map(async (commit) =>
      (await hasCommit(dir, commit)) ? [commit] : []
    )
  );

  return lines(
    await gitMust(
      dir,
      "rev-list",
      "--abbrev-commit",
      "HEAD",
      "--branches",
      "--not",
      "--remotes",
      ...held.flat()
    )
  );
};

/** A commit as its full hash and its short hash. */
export interface CommitId {
  hash: string;
  short: string;
}

/**
 * The commits of `output`, one `<hash> <short hash>` line each.
 *
 * @param output - The git output with one `<hash> <short hash>` line for each commit.
 * @returns The full hash and short hash of each commit.
 */
const commitIds = (output: string): CommitId[] =>
  lines(output).map((line) => {
    const [hash, short] = line.split(" ");

    return { hash, short };
  });

/**
 * The commit of each remote-tracking ref of the repository at `dir`.
 *
 * @param dir - The directory of the repository.
 * @returns The commit hashes of the remote-tracking refs.
 */
export const remoteTips = async (dir: string): Promise<string[]> =>
  lines(
    await gitMust(
      dir,
      "for-each-ref",
      "--format=%(objectname)",
      "refs/remotes/"
    )
  );

/**
 * Each commit of `HEAD`, of the local branches, of the tags and of `tips` in the repository at `dir` that no remote branch holds. git reads `tips` on its
 * standard input, so the length of the list does not change the command line.
 *
 * @param dir - The directory of the repository.
 * @param tips - The commits that git reads on its standard input.
 * @returns The commits that no remote branch holds.
 */
export const commitsOffRemotes = async (
  dir: string,
  tips: readonly string[]
): Promise<CommitId[]> =>
  commitIds(
    await gitMustWith(
      { input: tips.map((tip) => `${tip}\n`).join("") },
      dir,
      "rev-list",
      "--stdin",
      "--no-commit-header",
      "--format=%H %h",
      "HEAD",
      "--branches",
      "--tags",
      "--not",
      "--remotes"
    )
  );

/**
 * The commit of each stash entry of the repository at `dir`, newest first.
 *
 * @param dir - The directory of the repository.
 * @returns The commits of the stash entries, newest first.
 */
export const stashCommits = async (dir: string): Promise<CommitId[]> =>
  commitIds(await gitMust(dir, "stash", "list", "--format=%H %h"));

/**
 * The full hashes of `commits` that the repository at `dir` holds. It holds a commit when its object store has the commit, also with no ref
 * on it, unless only the remote-tracking refs of the ovnfs remotes (`refs/remotes/ovnfs/*`) hold it: `ovnfs rm` removes those refs. git reads
 * `commits` on its standard input, so the length of the list does not change the command line.
 *
 * @param dir - The directory of the repository.
 * @param commits - The commit hashes to check.
 * @returns The full hashes of the commits that the repository holds.
 */
export const heldCommits = async (
  dir: string,
  commits: readonly string[]
): Promise<Set<string>> => {
  if (commits.length === 0) {
    return new Set();
  }

  const [present, onlyOvnfs] = await Promise.all([
    gitMustWith(
      { input: commits.map((commit) => `${commit}\n`).join("") },
      dir,
      "cat-file",
      "--batch-check=%(objectname) %(objecttype)"
    ),
    gitMust(
      dir,
      "rev-list",
      "--glob=refs/remotes/ovnfs",
      "--not",
      "--exclude=refs/remotes/ovnfs/*",
      "--all"
    ),
  ]);

  const leaving = new Set(lines(onlyOvnfs));

  const found = lines(present)
    .map((line) => line.split(" "))
    .filter(([, type]) => type === "commit")
    .map(([name]) => name);

  return new Set(found.filter((commit) => !leaving.has(commit)));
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
