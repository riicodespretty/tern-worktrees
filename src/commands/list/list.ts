import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { worktreeOwner, worktreeRoot } from "@/config/paths/paths.ts";
import type { WorktreeKind, WorktreeRoot } from "@/config/paths/paths.ts";
import type { CliError } from "@/core/proc/proc.ts";
import {
  linkedMainOf,
  repoRoot,
  requireRepoRoot,
} from "@/git/layout/layout.ts";
import { worktreeStatus } from "@/git/worktrees/worktrees.ts";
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
 * A worktree that `list` returns, with its path, repository and branch. `dirty` is true when the worktree has uncommitted
 * changes, and `changed` is the number of changed files. `owner` is `tern` for a managed worktree (a linked worktree or a
 * managed checkout), and `omp` for an omp-owned worktree. `kind` is `linked` for a linked worktree and `checkout` for a managed
 * checkout.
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

const subdirs = (dir: string) => {
  const entries = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
    : [];

  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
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
  const { branch, count: changed, error } = await worktreeStatus(dir);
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
  const main = linkedMainOf(dir);

  if (main === null) {
    return null;
  }

  const owner = worktreeOwner(root, main, dir);

  if (owner === null || (owner === "omp" && !all)) {
    return null;
  }

  return await readEntry(dir, main, owner, "linked");
};

const mainCheckoutsOf = async (all: readonly OvnfsCheckout[]) => {
  const sources = new Set(
    all.flatMap(({ name, source }) =>
      name.startsWith(managedPrefix(source)) ? [source] : []
    )
  );

  const roots = await Promise.all(
    [...sources].map(async (source) => await repoRoot(sourceDirOf(all, source)))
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

  return await Promise.all(
    managed.map(
      async ({ checkout, main }) =>
        await readEntry(checkout.path, main, "tern", "checkout")
    )
  );
};

const readCheckoutRoot = async (
  bin: string | null,
  checkouts: readonly OvnfsCheckout[]
) => {
  if (bin === null) {
    return { checkoutRoot: null, warnings: [] };
  }

  try {
    return { checkoutRoot: await checkoutMount(bin), warnings: [] };
  } catch (error) {
    // SAFETY: `checkoutMount` throws a CliError only.
    const warnings = [`ovnfs status failed: ${(error as CliError).message}`];

    return {
      checkoutRoot:
        checkouts.length === 0 ? null : path.dirname(checkouts[0].path),
      warnings,
    };
  }
};

/**
 * `list [--repo <dir>] [--all]`: the managed worktrees of all repositories, or only of the repository that contains `dir`, as
 * `worktrees` (each a {@link ListedWorktree}). Linked worktrees come first, then managed checkouts. If `dir` is in an ovnfs
 * checkout, the command uses the folder that the checkout was opened on. With `--all`, it also lists the omp-owned worktrees.
 *
 * It does not search inside a worktree or a main checkout, and it skips every folder whose name starts with `.`. It runs at
 * most 8 processes at the same time. For a linked worktree, it reads the status with `git status` and the main checkout from
 * the `.git` file. Without `--repo`, it uses git to find the main checkout only for an ovnfs checkout whose name starts with
 * the folder name of its source and `-`.
 *
 * If git cannot count the changed files, for example because a submodule has a broken `.git` file, `list` counts again without
 * the submodules. The worktree then stays in the list with that count, or with 0 if the second count fails too, and gets a
 * warning.
 *
 * `root` is the worktree root. `checkoutRoot` is the folder that contains the ovnfs checkouts, or null when checkouts are off.
 * If `ovnfs status` fails, `checkoutRoot` is the folder of the first checkout, or null if none exists, and a warning starts with
 * `ovnfs status failed:`.
 *
 * @param args - The command-line arguments of `list`.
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
  const checkouts = await knownCheckouts(config);

  const mainCheckout =
    repo === undefined
      ? null
      : await requireRepoRoot(sourceDirOf(checkouts, repo));

  const rootRead = readCheckoutRoot(checkoutBackend(config), checkouts);

  const startDir =
    mainCheckout === null || all
      ? root.dir
      : path.join(root.dir, path.basename(mainCheckout));

  const found = await Promise.all(
    walk(startDir).map(async (dir) => await readWorktree(root, dir, all))
  );

  const linked = found.flatMap((entry) =>
    entry !== null &&
    (mainCheckout === null || entry.worktree.repo === mainCheckout)
      ? [entry]
      : []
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
  };
};
