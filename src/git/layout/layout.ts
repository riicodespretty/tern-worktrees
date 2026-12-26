import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { CliError } from "@/core/proc/proc.ts";
import { gitAt, lines } from "@/git/git.ts";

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
  const result = await gitAt(dir).run([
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
 * 3. For a linked worktree, or a folder in a git folder, it is the parent of the common git folder if the common git folder is named `.git`.
 * 4. A submodule folder has none. Every other folder is in a main checkout that keeps its git folder elsewhere.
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

const inRepo = <T>(dir: string, value: T | null) => {
  if (value === null) {
    throw new CliError("not_a_repo", `${dir} is not in a git repository`);
  }

  return value;
};

/** Like {@link repoRoot}, but throws `not_a_repo` when it gives null. */
export const requireRepoRoot = async (dir: string) =>
  inRepo(dir, await repoRoot(dir));

/**
 * The main checkout (`main`, as git reports it) and the role of `dir`, or null where {@link repoRoot} is null. The role is `main` for the top
 * of the main checkout, `linked` for the top of a linked worktree, and `inside` for any other folder in the repository. It compares real paths.
 */
export const checkoutAt = async (dir: string) => {
  const layout = await readLayout(dir);
  const main = mainCheckoutOf(layout);

  if (main === null) {
    return null;
  }

  const realDir = realpathSync(dir);
  const top = layout.topLevel === realDir;
  const role = main === realDir ? "main" : "linked";

  return { main, role: top ? role : ("inside" as const) };
};

/** Like {@link checkoutAt}, but throws `not_a_repo` when it gives null. */
export const requireCheckoutAt = async (dir: string) =>
  inRepo(dir, await checkoutAt(dir));

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
};

const GITDIR = "gitdir: ";

/** The git folder that the `.git` file of `dir` names, read with no process, or null when `dir` has no `.git` file. */
export const linkedGitDirOf = (dir: string) => {
  const gitFile = readText(path.join(dir, ".git"));

  return gitFile?.startsWith(GITDIR) === true
    ? path.resolve(dir, gitFile.slice(GITDIR.length).trim())
    : null;
};

/**
 * The git folder and the main checkout of the linked worktree with the top `dir`, read from its `.git` file and the `commondir` file of its
 * git folder without starting a process, or null when `dir` is not the top of a linked worktree of a main checkout. `main` is the same as the
 * `main` that {@link checkoutAt} returns for a `linked` role.
 */
export const linkedOf = (dir: string) => {
  const gitDir = linkedGitDirOf(dir);

  if (gitDir === null) {
    return null;
  }

  const common = readText(path.join(gitDir, "commondir"));

  const main =
    common === null
      ? null
      : aboveGitFolder(path.resolve(realpathSync(gitDir), common.trim()));

  return main === null ? null : { gitDir, main };
};

/** The `main` of {@link linkedOf}, or null. */
export const linkedMainOf = (dir: string) => linkedOf(dir)?.main ?? null;
