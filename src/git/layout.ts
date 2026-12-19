import { realpathSync } from "node:fs";
import path from "node:path";

import { CliError } from "@/core/proc/proc.ts";
import { gitRun, lines } from "@/git/git.ts";

interface Layout {
  bare: boolean;
  commonDir: string | undefined;
  gitDir: string | undefined;
  topLevel: string | undefined;
}

const layoutAt = async (dir: string) => {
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

const mainCheckoutOf = async ({
  bare,
  commonDir,
  gitDir,
  topLevel,
}: Layout) => {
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
 * It reads `git rev-parse`. git prints the lines that it can and then stops, so it fails with partial output in a git folder: the exit status
 * tells nothing more. A missing line is a missing field: each field for a folder in no repository, and the top level where git has no work
 * tree, in a git folder or a bare repository. The rules apply in this order:
 * 1. A folder in no repository, and a bare repository, have no main checkout.
 * 2. When the common git folder is `<top>/.git`, the main checkout is `<top>`.
 * 3. A linked worktree, or a folder in a git folder, has the folder above its common git folder when that folder has the name `.git`, else none.
 * 4. A submodule folder has none. Each other folder is in a main checkout that keeps its git folder elsewhere.
 *
 * @param dir - A directory in the repository.
 * @returns The path of the main checkout, or null.
 */
export const repoRoot = async (dir: string) =>
  await mainCheckoutOf(await layoutAt(dir));

/**
 * Like {@link repoRoot}, but throws `not_a_repo` when `dir` is not in a repository with a checkout.
 *
 * @param dir - A directory in the repository.
 * @returns The path of the main checkout.
 */
export const requireRepoRoot = async (dir: string) => {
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
export const checkoutAt = async (dir: string) => {
  const layout = await layoutAt(dir);
  const main = await mainCheckoutOf(layout);

  if (main === null) {
    return null;
  }

  const realDir = realpathSync(dir);

  if (layout.topLevel !== realDir) {
    const inside: Checkout = { main, role: "inside" };

    return inside;
  }

  const checkout: Checkout = {
    main,
    role: main === realDir ? "main" : "linked",
  };

  return checkout;
};

/**
 * Like {@link checkoutAt}, but throws `not_a_repo` when `dir` is not in a repository with a checkout.
 *
 * @param dir - The directory to examine.
 * @returns The main checkout and the role of `dir`.
 */
export const requireCheckoutAt = async (dir: string) => {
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
export const requireLinkable = async (root: string) => {
  const { commonDir } = await layoutAt(root);

  if (commonDir !== path.join(root, ".git")) {
    throw new CliError(
      "not_managed",
      `${root} keeps its git folder at ${commonDir}, so tern-wt could not find a linked worktree of it again`
    );
  }
};
