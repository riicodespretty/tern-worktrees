import { existsSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  applyPolicy,
  checkoutStep,
  deleteBranchAt,
} from "@/commands/remove/branch.ts";
import type {
  BranchKept,
  RemoveResult,
  Options,
  Context,
} from "@/commands/remove/context.ts";
import { readTabs, closeTabs } from "@/commands/remove/tabs.ts";
import { loadConfig, rebuildableSegments } from "@/config/config.ts";
import type { Config } from "@/config/config.ts";
import {
  isUnder,
  realpathOfExistingPart,
  worktreeOwner,
  worktreeRoot,
} from "@/config/paths.ts";
import type { WorktreeRoot } from "@/config/paths.ts";
import { CliError } from "@/core/proc.ts";
import { currentBranch, gitMust, gitRun } from "@/git/git.ts";
import { checkoutAt, requireCheckoutAt } from "@/git/layout.ts";
import { readOrigin } from "@/github/github.ts";
import {
  checkoutBackend,
  checkoutContaining,
  isManagedCheckout,
  listCheckouts,
  managedPrefix,
  removeCheckout,
} from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

const parse = (args: string[]): Options => {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "close-busy-tabs": { default: false, type: "boolean" },
      force: { default: false, type: "boolean" },
      "keep-tab": { default: false, type: "boolean" },
    },
  });

  const [target, ...rest] = parsed.positionals;

  if (target === undefined || rest.length > 0) {
    throw new CliError("bad_args", "remove needs one <path>");
  }

  const resolved = path.resolve(target);

  return {
    ...parsed.values,
    target: existsSync(resolved) ? realpathSync(resolved) : resolved,
  };
};

/** A checkout that `tern-wt` manages, the ovnfs binary that removes it, and its main checkout. */
interface ManagedCheckout {
  bin: string;
  checkout: OvnfsCheckout;
  main: string;
}

const removeWorktree = async (
  ctx: Context,
  force: boolean,
  rebuildable: readonly string[]
): Promise<void> => {
  if (force) {
    const forcedRemoval = await gitRun(
      ctx.root,
      "worktree",
      "remove",
      "--force",
      "--force",
      ctx.target
    );

    if (forcedRemoval.status !== 0 || existsSync(ctx.target)) {
      rmSync(ctx.target, { force: true, recursive: true });
      await gitRun(ctx.root, "worktree", "prune");
    }

    return;
  }

  await guardWorkToLose(
    ctx.target,
    { removing: "linked" },
    ctx.root,
    rebuildable
  );

  const removal = await gitRun(
    ctx.root,
    "-c",
    "status.showUntrackedFiles=all",
    "worktree",
    "remove",
    ctx.target
  );

  if (removal.status === 0) {
    return;
  }

  if (
    !removal.stderr.includes(
      "working trees containing submodules cannot be moved or removed"
    )
  ) {
    throw new CliError("git_failed", removal.stderr.trim());
  }

  await gitMust(ctx.root, "worktree", "remove", "--force", ctx.target);
};

const resultOf = (
  ctx: Context,
  branch: string | null,
  branchKept: BranchKept | null,
  closedBlocks: number[]
): RemoveResult => {
  const branchDeleted = branch !== null && branchKept === null;

  return {
    branch,
    branchDeleted,
    branchKept,
    closedBlocks,
    removed: ctx.target,
    repo: ctx.root,
    warnings: ctx.warnings,
  };
};

/**
 * The main checkout of the managed linked worktree at `target`, in the worktree root. Throws `not_managed` for each other folder.
 *
 * @param wtRoot - The worktree root that holds the managed worktrees.
 * @param target - The real path of the folder to remove.
 * @returns The path of the main checkout of the linked worktree.
 */
const linkedMain = async (
  wtRoot: WorktreeRoot,
  target: string
): Promise<string> => {
  const checkout = await requireCheckoutAt(target);

  if (checkout.role !== "linked") {
    throw new CliError(
      "not_managed",
      `${target} is not the top directory of a linked worktree of ${checkout.main}`
    );
  }

  const { main } = checkout;
  const owner = worktreeOwner(wtRoot, main, target);

  if (owner !== "tern") {
    const layout = path.join(wtRoot.dir, path.basename(main), "<slug>");
    throw new CliError(
      "not_managed",
      owner === "omp"
        ? `${target} is an omp-owned worktree, not ${layout}`
        : `${target} is not ${layout}`
    );
  }

  return main;
};

/**
 * The managed checkout at `target`. Null when no checkout holds `target`. Throws `not_managed` in three cases: `target` is a folder in a checkout
 * but not its top folder, ovnfs opened the checkout on a folder in a checkout, or the checkout is not a managed checkout.
 *
 * @param bin - The path of the ovnfs binary.
 * @param target - The real path of the folder to remove.
 * @returns The managed checkout with its ovnfs binary and main checkout, or null when no checkout holds `target`.
 */
const managedCheckoutAt = async (
  bin: string,
  target: string
): Promise<ManagedCheckout | null> => {
  const all = await listCheckouts(bin);
  const checkout = checkoutContaining(all, target);

  if (checkout === null) {
    return null;
  }

  if (realpathOfExistingPart(checkout.path) !== target) {
    throw new CliError(
      "not_managed",
      `${target} is not the top directory of the checkout ${checkout.path}`
    );
  }

  const source =
    checkoutContaining(all, checkout.source) === null
      ? await checkoutAt(checkout.source)
      : null;

  if (source?.role !== "main") {
    throw new CliError(
      "not_managed",
      `${target} is a checkout of ${checkout.source}, not of a main checkout`
    );
  }

  if (!isManagedCheckout(checkout, source.main)) {
    const layout = path.join(
      path.dirname(checkout.path),
      managedPrefix(source.main)
    );

    throw new CliError("not_managed", `${target} is not ${layout}<slug>`);
  }

  return { bin, checkout, main: source.main };
};

/**
 * The managed checkout at `target`, a folder that is not in the worktree root. With no ovnfs, or `"checkout": "linked"`, it starts no ovnfs process and throws `not_managed`.
 *
 * @param config - The loaded config of `tern-wt`.
 * @param wtRoot - The worktree root, for the error message.
 * @param target - The real path of the folder to remove.
 * @returns The managed checkout with its ovnfs binary and main checkout.
 */
const checkoutTarget = async (
  config: Config,
  wtRoot: WorktreeRoot,
  target: string
): Promise<ManagedCheckout> => {
  const bin = checkoutBackend(config);
  const managed = bin === null ? null : await managedCheckoutAt(bin, target);

  if (managed === null) {
    throw new CliError("not_managed", `${target} is not under ${wtRoot.dir}`);
  }

  return managed;
};

const tearDownLinked = async (
  options: Options,
  config: Config,
  main: string
): Promise<RemoveResult> => {
  const branch = await currentBranch(options.target);

  const ctx: Context = {
    origin: await readOrigin(main),
    root: main,
    target: options.target,
    warnings: [],
  };

  const tabs = await readTabs(ctx, options);
  await removeWorktree(
    ctx,
    options.force,
    rebuildableSegments(config, ctx.origin.github)
  );
  const closedBlocks = await closeTabs(ctx, tabs);

  const branchKept =
    branch === null ? null : await applyPolicy(ctx, config.teardown, branch);

  return resultOf(ctx, branch, branchKept, closedBlocks);
};

/**
 * Tears down a managed checkout. In order: it reads the tabs and runs the busy check, runs the guard unless `--force`, selects the branch step,
 * runs `ovnfs rm --force`, closes the tabs, then deletes the branch of the main checkout when the step gives its tip. A failed `ovnfs rm` is
 * `ovnfs_failed`, and then no tab closes and no branch is deleted.
 *
 * @param options - The parsed flags and the target of `remove`.
 * @param config - The loaded config of `tern-wt`.
 * @returns The output of `remove` for the checkout.
 */
const tearDownCheckout = async (
  options: Options,
  config: Config,
  { bin, checkout, main }: ManagedCheckout
): Promise<RemoveResult> => {
  const branch = await currentBranch(options.target);

  const ctx: Context = {
    origin: await readOrigin(main),
    root: main,
    target: options.target,
    warnings: [],
  };

  const tabs = await readTabs(ctx, options);

  if (!options.force) {
    await guardWorkToLose(
      ctx.target,
      { removing: "checkout" },
      main,
      rebuildableSegments(config, ctx.origin.github)
    );
  }

  const step =
    branch === null
      ? { kept: null }
      : await checkoutStep(ctx, config.teardown, branch);

  await removeCheckout(bin, checkout.name);
  const closedBlocks = await closeTabs(ctx, tabs);

  const branchKept =
    "tip" in step
      ? await deleteBranchAt(ctx, step.branch, step.tip)
      : step.kept;

  return resultOf(ctx, branch, branchKept, closedBlocks);
};

/**
 * `remove <path> [--force] [--close-busy-tabs] [--keep-tab]`: removes a managed worktree and closes the Tern blocks in it. It removes a linked
 * worktree with `git worktree remove` and a checkout with `ovnfs rm`. Then it deletes the branch when the teardown policy says so.
 * Ignored files that are hard to rebuild stop it as uncommitted changes do. For a checkout, it also stops on the commits and the stash entries
 * that only the checkout holds. The only write of `tern-wt` to the main checkout is the delete of its local branch of the same name, and
 * `ovnfs rm` removes its own `ovnfs/<name>` remote there.
 * A block that runs a program or a job other than its idle shell stops it with `busy_tabs`, also with `--force`. `--close-busy-tabs` skips that check.
 * The block of this `tern-wt remove` (`$TERN_PANE`) is idle when it is a shell that runs only this `tern-wt remove`. It stays open with a warning in each mode.
 *
 * @param args - The command line arguments after `remove`.
 * @returns The output of `remove`, with the removed folder, the branch result, the closed blocks and the warnings.
 */
export const run = async (args: string[]): Promise<RemoveResult> => {
  const options = parse(args);
  const config = loadConfig();
  const wtRoot = await worktreeRoot();

  if (!isUnder(options.target, wtRoot.dir)) {
    return await tearDownCheckout(
      options,
      config,
      await checkoutTarget(config, wtRoot, options.target)
    );
  }

  return await tearDownLinked(
    options,
    config,
    await linkedMain(wtRoot, options.target)
  );
};
