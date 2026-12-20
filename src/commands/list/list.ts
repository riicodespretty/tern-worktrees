import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { worktreeOwner, worktreeRoot } from "@/config/paths/paths.ts";
import type { WorktreeKind, WorktreeRoot } from "@/config/paths/paths.ts";
import { inspectItems } from "@/core/inspection-pool.ts";
import type { CliError } from "@/core/proc/proc.ts";
import { currentBranch } from "@/git/git.ts";
import { checkoutAt, repoRoot, requireRepoRoot } from "@/git/layout/layout.ts";
import { changedFileCount } from "@/git/worktrees/worktrees.ts";
import {
  checkoutBackend,
  checkoutMount,
  knownCheckouts,
  managedCheckouts,
  managedPrefix,
  sourceDirOf,
} from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

/**
 * A worktree that `list` gives, with its path, repository and branch. `dirty` is true when the worktree has uncommitted changes.
 * `changed` is the number of its changed files. `owner` is `tern` for a managed worktree (a linked worktree or a managed checkout), and `omp`
 * for an omp-owned worktree. `kind` is `linked` for a linked worktree and `checkout` for a managed checkout.
 */
export interface ListedWorktree {
  path: string;
  repo: string;
  branch: string | null;
  dirty: boolean;
  changed: number;
  owner: "tern" | "omp";
  kind: WorktreeKind;
}

/**
 * The output of `list`. `warnings` names each worktree in the output where git could not count the changed files, with the git error, and a failed `ovnfs status`.
 * `checkoutRoot` is the folder that holds the ovnfs checkouts, or null when checkouts are off.
 */
export interface ListResult {
  checkoutRoot: string | null;
  root: string;
  warnings: string[];
  worktrees: ListedWorktree[];
}

interface Found {
  warning: string | null;
  worktree: ListedWorktree;
}

const subdirs = (dir: string) => {
  const entries = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
    : [];

  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name))
    .toSorted((left, right) => left.localeCompare(right, "en"));
};

const walk = (dir: string) => {
  const found: string[] = existsSync(path.join(dir, ".git"))
    ? [dir]
    : subdirs(dir).flatMap(walk);

  return found;
};

const readEntry = async (
  dir: string,
  mainCheckout: string,
  owner: "tern" | "omp",
  kind: WorktreeKind
) => {
  const branch = await currentBranch(dir);
  const { count: changed, error } = await changedFileCount(dir);
  const dirty = changed > 0;

  return {
    warning:
      error === null ? null : `changed files not counted in ${dir}: ${error}`,
    worktree: {
      branch,
      changed,
      dirty,
      kind,
      owner,
      path: dir,
      repo: mainCheckout,
    },
  };
};

const readWorktree = async (root: WorktreeRoot, dir: string, all: boolean) => {
  const checkout = await checkoutAt(dir);

  if (checkout?.role !== "linked") {
    return null;
  }

  const owner = worktreeOwner(root, checkout.main, dir);

  if (owner === null || (owner === "omp" && !all)) {
    return null;
  }

  return await readEntry(dir, checkout.main, owner, "linked");
};

const mainCheckoutsOf = async (all: readonly OvnfsCheckout[]) => {
  const sources = new Set<string>();

  for (const checkout of all) {
    if (checkout.name.startsWith(managedPrefix(checkout.source))) {
      sources.add(checkout.source);
    }
  }

  const roots = await inspectItems(
    [...sources],
    async (source) => await repoRoot(sourceDirOf(all, source))
  );

  return [...new Set(roots.filter((root): root is string => root !== null))];
};

const readCheckouts = async (
  all: readonly OvnfsCheckout[],
  mainCheckout: string | null
) => {
  const mains =
    mainCheckout === null ? await mainCheckoutsOf(all) : [mainCheckout];

  const managed = mains
    .flatMap((main) =>
      managedCheckouts(all, main).map((checkout) => ({ checkout, main }))
    )
    .toSorted((left, right) =>
      left.checkout.path.localeCompare(right.checkout.path, "en")
    );

  return await inspectItems(
    managed,
    async ({ checkout, main }) =>
      await readEntry(checkout.path, main, "tern", "checkout")
  );
};

interface CheckoutRoot {
  checkoutRoot: string | null;
  warnings: string[];
}

const readCheckoutRoot = async (
  bin: string,
  checkouts: readonly OvnfsCheckout[]
) => {
  try {
    return {
      checkoutRoot: await checkoutMount(bin),
      warnings: [],
    } satisfies CheckoutRoot;
  } catch (error) {
    // SAFETY: `checkoutMount` throws a CliError only.
    const warnings = [`ovnfs status failed: ${(error as CliError).message}`];

    return {
      checkoutRoot:
        checkouts.length === 0 ? null : path.dirname(checkouts[0].path),
      warnings,
    } satisfies CheckoutRoot;
  }
};

/**
 * `list [--repo <dir>] [--all]`: the managed worktrees of all repositories, linked worktrees and then managed checkouts, or only of the repository that
 * contains `dir`. A `dir` in an ovnfs checkout stands for the folder that the checkout was opened on. With `--all`, it also lists the omp-owned worktrees.
 * It does not look in a worktree or a main checkout. It reads at most 8 worktrees at the same time.
 *
 * It reads each worktree with one git process at a time: {@link inspectItems} bounds the folders, not the git processes, so at most 8 git
 * processes run (D19). When git cannot count the changed files of a worktree, for example because a submodule has a broken `.git` file, the
 * worktree stays in the list with the count that does not include the submodules, and gets a warning. Without `--repo`, it runs git only for
 * an ovnfs checkout with a name that starts with the folder name of its source and `-`. When `ovnfs status` fails, `checkoutRoot` is the
 * folder of the first checkout, or null when there is none, with a warning that starts with `ovnfs status failed:`.
 *
 * @param args - The command-line arguments that `list` gets.
 * @returns The rows of the worktrees, the root folders and the warnings.
 */
export const run = async (args: string[]) => {
  const { all, repo } = parseArgs({
    args,
    options: {
      all: { default: false, type: "boolean" },
      repo: { type: "string" },
    },
  }).values;

  const root = await worktreeRoot();
  const config = loadConfig();
  const bin = checkoutBackend(config);
  const checkouts = await knownCheckouts(config);

  const mainCheckout =
    repo === undefined
      ? null
      : await requireRepoRoot(sourceDirOf(checkouts, repo));

  const rootRead =
    bin === null
      ? { checkoutRoot: null, warnings: [] }
      : readCheckoutRoot(bin, checkouts);

  const startDir =
    mainCheckout === null || all
      ? root.dir
      : path.join(root.dir, path.basename(mainCheckout));

  const found = await inspectItems(
    walk(startDir),
    async (dir) => await readWorktree(root, dir, all)
  );

  const linked = found.filter(
    (entry): entry is Found =>
      entry !== null &&
      (mainCheckout === null || entry.worktree.repo === mainCheckout)
  );

  const listed = [...linked, ...(await readCheckouts(checkouts, mainCheckout))];
  const { checkoutRoot, warnings } = await rootRead;

  return {
    checkoutRoot,
    root: root.dir,
    warnings: [
      ...listed.flatMap((entry) =>
        entry.warning === null ? [] : [entry.warning]
      ),
      ...warnings,
    ],
    worktrees: listed.map((entry) => entry.worktree),
  } satisfies ListResult;
};
