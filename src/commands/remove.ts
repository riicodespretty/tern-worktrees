import { existsSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig, rebuildableSegments } from "../config.ts";
import type { Config, Teardown } from "../config.ts";
import {
  checkoutAt,
  commitIfAny,
  currentBranch,
  fetchOrigin,
  gitMust,
  gitRun,
  isAncestor,
  requireCheckoutAt,
} from "../git.ts";
import { defaultBranch, listPullRequests, readOrigin } from "../github.ts";
import type { Origin } from "../github.ts";
import {
  checkoutBackend,
  checkoutContaining,
  isManagedCheckout,
  listCheckouts,
  managedPrefix,
  removeCheckout,
} from "../ovnfs.ts";
import type { OvnfsCheckout } from "../ovnfs.ts";
import {
  envVar,
  isUnder,
  realpathOfExistingPart,
  worktreeOwner,
  worktreeRoot,
} from "../paths.ts";
import type { WorktreeRoot } from "../paths.ts";
import { CliError, run as runProcess } from "../proc.ts";
import { close, ls, placedUnder, processOf } from "../tern.ts";
import type {
  BusyBlock,
  PlacedBlock,
  TernProcessSnapshot,
  TernTab,
} from "../tern.ts";
import { guardWorkToLose } from "../work-to-lose.ts";

/**
 * Why `remove` kept the branch: the teardown policy `worktree`, a branch that is not merged (also when the merge check failed), a failed
 * `git branch -D`, or, for a checkout, a branch of the main checkout with commits that the checkout does not hold.
 */
export type BranchKept = "not_deleted" | "not_merged" | "policy";

/**
 * The output of `remove`. `repo` is the main checkout of the removed worktree. `branchKept` is null when `remove` deleted the branch, and for a detached `HEAD`.
 * `branchDeleted` is also true for a checkout when the main checkout does not have its branch: that branch was only in the checkout, and `ovnfs rm` removed it.
 */
export interface RemoveResult {
  removed: string;
  repo: string;
  branch: string | null;
  branchDeleted: boolean;
  branchKept: BranchKept | null;
  closedBlocks: number[];
  warnings: string[];
}

interface Options {
  "close-busy-tabs": boolean;
  force: boolean;
  "keep-tab": boolean;
  target: string;
}

interface Context {
  origin: Origin;
  root: string;
  target: string;
  warnings: string[];
}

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

const warnOnCliError = async <T>(
  ctx: Context,
  label: string,
  fallback: T,
  action: () => Promise<T>
): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof CliError)) {
      throw error;
    }

    ctx.warnings.push(`${label}: ${error.message}`);

    return fallback;
  }
};

/** The blocks of the worktree to close: `own`, the block of this `tern-wt remove`, which stays open, and `others`. */
interface Tabs {
  own: number[];
  others: number[];
}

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

const closeBlocks = async (
  ctx: Context,
  blocks: number[]
): Promise<number[]> => {
  const closed = await Promise.all(
    blocks.map(
      async (block) =>
        await warnOnCliError(
          ctx,
          `block ${block} not closed`,
          null,
          async () => {
            await close(block);

            return block;
          }
        )
    )
  );

  return closed.filter((block) => block !== null);
};

const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "tcsh",
  "csh",
  "nu",
  "pwsh",
  "powershell",
  "cmd.exe",
]);

/**
 * The first process other than this `tern-wt remove` that the shell `pid` of `block` started, for example a job in the background, or null. A failed `pgrep` is `tern_failed`.
 *
 * @param block - The ID of the block, for the error message.
 * @param pid - The process ID of the shell in the block.
 * @returns The first child process other than this `tern-wt remove`, or null when the shell has no such process.
 */
const jobOf = async (
  block: number,
  pid: number
): Promise<BusyBlock["process"] | null> => {
  const listed = await runProcess(["pgrep", "-l", "-P", String(pid)]);

  if (listed.status === 1) {
    return null;
  }

  if (listed.status !== 0) {
    throw new CliError(
      "tern_failed",
      `Cannot inspect block ${block}: pgrep exited ${listed.status}: ${listed.stderr.trim()}`
    );
  }

  const jobs = listed.stdout
    .trim()
    .split("\n")
    .map((line) => {
      const gap = line.indexOf(" ");
      const name = line.slice(gap + 1);

      return { name, pid: Number(line.slice(0, gap)) };
    });

  return jobs.find((job) => job.pid !== process.pid) ?? null;
};

/**
 * The process that keeps `block` busy, or null. Idle: no program, or a shell at its prompt that runs no job.
 * A shell is at its prompt with no foreground process, when it holds its own terminal, or when this `tern-wt remove` holds it.
 * A program other than a shell is busy also with no foreground process.
 *
 * @param block - The ID of the block to check.
 * @returns The process that keeps the block busy, or null when the block is idle.
 */
const busyProcess = async (
  block: number,
  { child, foreground }: TernProcessSnapshot
): Promise<BusyBlock["process"] | null> => {
  const atPrompt =
    child !== null &&
    SHELLS.has(child.name) &&
    [undefined, child.pid, process.pid].includes(foreground?.pid);

  return atPrompt ? await jobOf(block, child.pid) : (foreground ?? child);
};

const placeOf = (tab: TernTab | null): string => {
  if (tab === null) {
    return "parked";
  }

  return `in tab ${tab.name === null ? tab.id : JSON.stringify(tab.name)}`;
};

/**
 * Throws `busy_tabs` when a terminal block in `blocks` runs a program or a job other than its idle shell. It does not read a block that is not a terminal.
 *
 * @param blocks - The blocks of the worktree to check.
 */
const guardBusyTabs = async (blocks: PlacedBlock[]): Promise<void> => {
  const terminals = blocks.filter(({ block }) => block.program !== "");

  const found = await Promise.all(
    terminals.map(async (entry) => {
      const busyWith = await busyProcess(
        entry.block.id,
        await processOf(entry.block.id)
      );

      return busyWith === null ? [] : [{ ...entry, process: busyWith }];
    })
  );

  const busy = found.flat();

  if (busy.length === 0) {
    return;
  }

  const described = busy.map(
    ({ block, process, tab }) =>
      `${block.id} ${placeOf(tab)} (${process.name}, pid ${process.pid})`
  );

  const reported: BusyBlock[] = busy.map(
    ({ block, process: { name, pid }, session, tab }) => ({
      block: block.id,
      process: { name, pid },
      session: session?.id ?? null,
      tab: tab?.id ?? null,
    })
  );

  throw new CliError(
    "busy_tabs",
    `Busy blocks: ${described.join(", ")}. Pass --close-busy-tabs to close them after the user agrees`,
    { blocks: reported }
  );
};

/** Where the merge check tests the branch: `dir` is the repository that git runs in, and `tip` is the ref or commit that it tests. */
interface MergeSite {
  dir: string;
  tip: string;
}

const hasMergedPullRequest = async (
  ctx: Context,
  branch: string,
  site: MergeSite
): Promise<boolean> => {
  const repoRef = ctx.origin.github;

  if (repoRef === null) {
    return false;
  }

  const { error, prs } = await listPullRequests(
    repoRef,
    [`--head=${branch}`, "--state", "merged"],
    ["headRefOid"]
  );

  if (error !== null) {
    ctx.warnings.push(`merged PR check failed: ${error}`);

    return false;
  }

  const held = await Promise.all(
    prs.map(async (pr) => await isAncestor(site.dir, site.tip, pr.headRefOid))
  );

  return held.includes(true);
};

/**
 * Tells if the tip of `site` is merged. It fetches in `site.dir`, and reads the default branch in the main checkout. The fallback of that read
 * is the current branch of the main checkout.
 *
 * @param ctx - The state of the removal, with the main checkout, the origin and the warnings.
 * @param branch - The name of the branch for the merged pull request check.
 * @param site - The repository and the tip that the merge check tests.
 * @returns True when the default branch of `origin` or a merged pull request holds the tip.
 */
const isMerged = async (
  ctx: Context,
  branch: string,
  site: MergeSite
): Promise<boolean> => {
  const fetchWarning = await fetchOrigin(site.dir, false);

  if (fetchWarning !== null) {
    ctx.warnings.push(fetchWarning);
  }

  const base = await defaultBranch(ctx.root, ctx.origin.github);

  return (
    (await isAncestor(site.dir, site.tip, `origin/${base}`)) ||
    (await hasMergedPullRequest(ctx, branch, site))
  );
};

/**
 * Why the teardown policy keeps `branch`, or null when it deletes it.
 *
 * @param ctx - The state of the removal, with the main checkout, the origin and the warnings.
 * @param teardown - The teardown policy from the config.
 * @param branch - The name of the local branch.
 * @param site - The repository and the tip that the merge check tests.
 * @returns The `branchKept` value when the policy keeps the branch, or null when the policy deletes it.
 */
const keptByPolicy = async (
  ctx: Context,
  teardown: Teardown,
  branch: string,
  site: MergeSite
): Promise<BranchKept | null> => {
  if (teardown === "worktree") {
    return "policy";
  }

  if (
    teardown === "worktree+merged-branch" &&
    !(await warnOnCliError(
      ctx,
      "merge check failed",
      false,
      async () => await isMerged(ctx, branch, site)
    ))
  ) {
    ctx.warnings.unshift(`kept local branch ${branch}: not merged`);

    return "not_merged";
  }

  return null;
};

/**
 * Keeps the local `branch` of the main checkout: adds the warning `branch <branch> not deleted: <reason>` and gives `not_deleted`.
 *
 * @param ctx - The state of the removal that gets the warning.
 * @param branch - The name of the local branch to keep.
 * @param reason - The cause that the warning tells.
 * @returns The value `not_deleted`.
 */
const keepBranch = (
  ctx: Context,
  branch: string,
  reason: string
): BranchKept => {
  ctx.warnings.unshift(`branch ${branch} not deleted: ${reason}`);

  return "not_deleted";
};

/**
 * Deletes the local `branch` of the main checkout with `git branch -D`, which refuses a branch that is checked out. Gives `not_deleted` when git refuses.
 *
 * @param ctx - The state of the removal, with the main checkout and the warnings.
 * @param branch - The name of the local branch to delete.
 * @returns Null when git deletes the branch, or `not_deleted` when git refuses.
 */
const deleteBranch = async (
  ctx: Context,
  branch: string
): Promise<BranchKept | null> => {
  const deletion = await gitRun(ctx.root, "branch", "-D", "--", branch);

  return deletion.status === 0
    ? null
    : keepBranch(ctx, branch, deletion.stderr.trim());
};

const applyPolicy = async (
  ctx: Context,
  teardown: Teardown,
  branch: string
): Promise<BranchKept | null> =>
  (await keptByPolicy(ctx, teardown, branch, {
    dir: ctx.root,
    tip: `refs/heads/${branch}`,
  })) ?? (await deleteBranch(ctx, branch));

/** What the teardown of a checkout does to the local branch of the main checkout: keep it, with the cause or null when it has none, or delete `branch` at `tip`. */
type CheckoutStep =
  | { kept: BranchKept | null }
  | { branch: string; tip: string };

/**
 * The {@link CheckoutStep} for `branch`, read before `ovnfs rm` removes the checkout. The cause is null when the main checkout has no local branch of
 * that name. It deletes the branch only when the HEAD commit of the checkout holds the tip of the branch of the main checkout, so a commit that the main
 * checkout added to the branch after the open keeps the branch. The merge check tests the HEAD commit of the checkout, in the checkout.
 *
 * @param ctx - The state of the removal, with the main checkout, the checkout and the warnings.
 * @param teardown - The teardown policy from the config.
 * @param branch - The name of the branch of the checkout.
 * @returns The branch and its tip to delete, or the cause that keeps the branch.
 */
const checkoutStep = async (
  ctx: Context,
  teardown: Teardown,
  branch: string
): Promise<CheckoutStep> => {
  const tip = await commitIfAny(ctx.root, `refs/heads/${branch}`);

  if (tip === null) {
    return { kept: null };
  }

  if (teardown !== "worktree" && !(await isAncestor(ctx.target, tip, "HEAD"))) {
    return {
      kept: keepBranch(
        ctx,
        branch,
        "the main checkout has commits on it that the checkout does not hold"
      ),
    };
  }

  const kept = await keptByPolicy(ctx, teardown, branch, {
    dir: ctx.target,
    tip: "HEAD",
  });

  return kept === null ? { branch, tip } : { kept };
};

/**
 * Deletes the local `branch` of the main checkout when it still points at `tip`, so a commit that the main checkout adds to the branch during the
 * teardown keeps the branch. The delete runs `git branch -D`, which refuses a branch that a worktree, a `git rebase` or a `git bisect` holds, and removes the
 * config of the branch. Gives `not_deleted` when the branch moved or git refuses.
 *
 * @param ctx - The state of the removal, with the main checkout and the warnings.
 * @param branch - The name of the local branch to delete.
 * @param tip - The commit that the branch pointed at before the teardown.
 * @returns Null when git deletes the branch, or `not_deleted` when the branch moved or git refuses.
 */
const deleteBranchAt = async (
  ctx: Context,
  branch: string,
  tip: string
): Promise<BranchKept | null> =>
  (await commitIfAny(ctx.root, `refs/heads/${branch}`)) === tip
    ? await deleteBranch(ctx, branch)
    : keepBranch(ctx, branch, "it moved during the teardown");

/**
 * Reads the blocks of the worktree, none with `--keep-tab`, and throws `busy_tabs` for a busy block unless `--close-busy-tabs`.
 *
 * @param ctx - The state of the removal, with the target folder and the warnings.
 * @param options - The parsed flags and the target of `remove`.
 * @returns The block of this `tern-wt remove` and the other blocks of the worktree.
 */
const readTabs = async (ctx: Context, options: Options): Promise<Tabs> => {
  const blocks = options["keep-tab"]
    ? []
    : await warnOnCliError(ctx, "tabs not closed", [], async () =>
        placedUnder(await ls(), ctx.target)
      );

  const ownPane = envVar("TERN_PANE");

  const own = blocks
    .filter(({ block }) => String(block.id) === ownPane)
    .map(({ block }) => block.id);

  const others = blocks
    .filter(({ block }) => !own.includes(block.id))
    .map(({ block }) => block.id);

  await guardBusyTabs(options["close-busy-tabs"] ? [] : blocks);

  return { others, own };
};

const closeTabs = async (
  ctx: Context,
  { others, own }: Tabs
): Promise<number[]> => {
  ctx.warnings.push(
    ...own.map(
      (block) => `block ${block} not closed: it runs this tern-wt remove`
    )
  );

  return await closeBlocks(ctx, others);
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
