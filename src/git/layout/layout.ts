import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { CliError } from "@/core/proc/proc.ts";
import { git, lines } from "@/git/git.ts";

/**
 * Where a folder is in its repository, from one `git rev-parse`. A field is undefined when git does not print it: each field for a folder
 * in no repository, `topLevel` and `superproject` where git has no work tree, and `superproject` when the folder is not in a submodule.
 */
export interface Layout {
  bare: boolean;
  commonDir: string | undefined;
  gitDir: string | undefined;
  fetchHead: string | undefined;
  topLevel: string | undefined;
  superproject: string | undefined;
}

/** Reads the `git rev-parse` lines of {@link readLayout}. git prints the lines that it can and stops at the first that it cannot print. */
export const parseLayout = (output: string) => {
  const [commonDir, gitDir, bare, fetchHead, topLevel, superproject] =
    lines(output);

  return {
    bare: bare === "true",
    commonDir,
    fetchHead,
    gitDir,
    superproject,
    topLevel,
  } satisfies Layout;
};

/** The {@link Layout} of `dir` from one git process. */
export const readLayout = async (dir: string) => {
  const result = await git.run([
    "-C",
    dir,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--git-dir",
    "--is-bare-repository",
    "--git-path",
    "FETCH_HEAD",
    "--show-toplevel",
    "--show-superproject-working-tree",
  ]);

  return parseLayout(result.stdout);
};

const aboveGitFolder = (commonDir: string) =>
  path.basename(commonDir) === ".git" ? path.dirname(commonDir) : null;

/**
 * The main checkout of `layout`, or null. The rules apply in this order:
 * 1. A folder in no repository, and a bare repository, have no main checkout.
 * 2. When the common git folder is `<top>/.git`, the main checkout is `<top>`.
 * 3. A linked worktree, or a folder in a git folder, has the folder above its common git folder when that folder has the name `.git`.
 * 4. A submodule folder has none. Each other folder is in a main checkout that keeps its git folder elsewhere.
 */
export const mainCheckoutOf = (layout: Layout) => {
  const { bare, commonDir, gitDir, superproject, topLevel } = layout;

  if (bare || commonDir === undefined) {
    return null;
  }

  if (topLevel !== undefined && commonDir === path.join(topLevel, ".git")) {
    return topLevel;
  }

  if (gitDir !== commonDir || topLevel === undefined) {
    return aboveGitFolder(commonDir);
  }

  return superproject === undefined ? topLevel : null;
};

/** The main checkout of the repository that holds `dir`, or null: no repository with a checkout, a bare repository, or a submodule folder. */
export const repoRoot = async (dir: string) =>
  mainCheckoutOf(await readLayout(dir));

/** Like {@link repoRoot}, but throws `not_a_repo` when it gives null. */
export const requireRepoRoot = async (dir: string) => {
  const root = await repoRoot(dir);

  if (root === null) {
    throw new CliError("not_a_repo", `${dir} is not in a git repository`);
  }

  return root;
};

/** The position of a folder in its repository: the top of the main checkout, the top of a linked worktree, or a different folder in the repository. */
export type CheckoutRole = "main" | "linked" | "inside";

/** A folder in a repository with a checkout: `main` is the main checkout, as git reports it. */
export interface Checkout {
  main: string;
  role: CheckoutRole;
}

/** The main checkout and the {@link CheckoutRole} of `dir`, or null where {@link repoRoot} is null. It compares real paths. */
export const checkoutAt = async (dir: string) => {
  const layout = await readLayout(dir);
  const main = mainCheckoutOf(layout);

  if (main === null) {
    return null;
  }

  const realDir = realpathSync(dir);

  if (layout.topLevel !== realDir) {
    return { main, role: "inside" } satisfies Checkout;
  }

  const checkout: Checkout = {
    main,
    role: main === realDir ? "main" : "linked",
  };

  return checkout;
};

/** Like {@link checkoutAt}, but throws `not_a_repo` when it gives null. */
export const requireCheckoutAt = async (dir: string) => {
  const checkout = await checkoutAt(dir);

  if (checkout === null) {
    throw new CliError("not_a_repo", `${dir} is not in a git repository`);
  }

  return checkout;
};

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
};

const GITDIR = "gitdir: ";

/**
 * The main checkout of the linked worktree with the top `dir`, read from its `.git` file and the `commondir` file of its git folder with no
 * process, or null when `dir` is not the top of a linked worktree of a main checkout. It gives what {@link checkoutAt} gives for a `linked` role.
 */
export const linkedMainOf = (dir: string) => {
  const gitFile = readText(path.join(dir, ".git"));

  if (gitFile?.startsWith(GITDIR) !== true) {
    return null;
  }

  const absolute = path.resolve(dir, gitFile.slice(GITDIR.length).trim());
  const common = readText(path.join(absolute, "commondir"));

  return common === null
    ? null
    : aboveGitFolder(path.resolve(realpathSync(absolute), common.trim()));
};

/**
 * Throws `not_managed` when the main checkout `root` keeps its git folder elsewhere than `<root>/.git`. git then records no path from a
 * linked worktree to `root`, so `list` and `remove` could not find the worktree.
 */
export const requireLinkable = async (root: string) => {
  const { commonDir } = await readLayout(root);

  if (commonDir !== path.join(root, ".git")) {
    throw new CliError(
      "not_managed",
      `${root} keeps its git folder at ${commonDir}, so tern-wt could not find a linked worktree of it again`
    );
  }
};
