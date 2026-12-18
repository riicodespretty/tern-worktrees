import { lstatSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  finishLeft,
  holdCheckout,
  openCheckoutThen,
} from "../checkout-place.ts";
import { loadConfig, rebuildableSegments, setupCommands } from "../config.ts";
import type { Config } from "../config.ts";
import {
  fetchOrigin,
  gitMust,
  gitRun,
  hasRef,
  requireBranchName,
  requireLinkable,
  requireRepoRoot,
  updateSubmodules,
  worktrees,
} from "../git.ts";
import type { Worktree } from "../git.ts";
import { defaultBranch, ghMust, ghMustWith, readOrigin } from "../github.ts";
import type { GhPullRequest, Origin } from "../github.ts";
import { chooseIssueBranch, issueStart, recordIssue } from "../issue.ts";
import type { CreatedIssue, IssueSource, SuggestedIssue } from "../issue.ts";
import { ompSettings, ompWorktreeAdd } from "../omp.ts";
import {
  checkoutBackend,
  checkoutName,
  knownCheckouts,
  reusableCheckout,
  sourceDirOf,
} from "../ovnfs.ts";
import type { OvnfsCheckout } from "../ovnfs.ts";
import {
  isUnder,
  makeTernWtHome,
  pathConflict,
  worktreeOwner,
  worktreePath,
  worktreeRoot,
} from "../paths.ts";
import type { WorktreeKind, WorktreeOwner, WorktreeRoot } from "../paths.ts";
import { badArgs, CliError } from "../proc.ts";
import { relocate } from "../relocate.ts";
import { nameWithOwner } from "../repo-ref.ts";
import {
  blocksUnder,
  focus,
  ls,
  newSession,
  newTab,
  rename,
  sessionForRepo,
  typeInto,
  waitForPrompt,
} from "../tern.ts";

/** How `create` got the worktree. */
export type CreateStatus = "created" | "relocated" | "reused";

/** How long `create` waits for the shell prompt of the tab it opened before it types the setup commands. */
const SETUP_PROMPT_SECONDS = 30;

/** Who owns the worktree that `create` gives: `tern` or `omp` as {@link worktreeOwner} says, or `main` for the main checkout. */
type Owner = Exclude<WorktreeOwner, null> | "main";

/** The Tern tab that shows the worktree. */
export interface CreatedTab {
  block: number;
  opened: boolean;
  session: string;
}

/**
 * The output of `create`. `carried` lists the ignored files that a relocation copied into the rebuilt worktree, and is empty otherwise.
 * `issue` is set for `--issue` with an issue reference.
 * `kind` is `linked` for a linked worktree, `checkout` for a checkout, and null for the main checkout.
 * `owner` is `tern` for a tern-managed worktree, `omp` for an omp-owned one and `main` for the main checkout.
 * `setup` holds the setup commands of a new worktree as one `line`. `typed` is true when `create` typed the line into the tab that it opened. `setup` is null for a reused or relocated worktree, and for a repository without setup commands.
 */
export interface CreateResult {
  branch: string;
  carried: string[];
  issue?: CreatedIssue;
  kind: WorktreeKind | null;
  owner: Owner;
  path: string;
  repo: string;
  setup: { line: string; typed: boolean } | null;
  status: CreateStatus;
  tab: CreatedTab | null;
  warnings: string[];
}

interface Options {
  branch?: string;
  issue?: string;
  new: boolean;
  "no-tab": boolean;
  pr?: string;
  relocate: boolean;
  repo?: string;
  suggest: boolean;
}

/**
 * `clone` is the omp binary when omp clone mode makes the worktrees, else null. `ovnfs` is the ovnfs binary when ovnfs makes the worktrees, else null.
 * `checkouts` lists each checkout of `ovnfs ls` when ovnfs makes the worktrees, else none.
 */
interface Context {
  checkouts: OvnfsCheckout[];
  clone: string | null;
  config: Config;
  fetchWarning: string | null;
  origin: Origin;
  ovnfs: string | null;
  repoName: string;
  root: string;
  warnings: string[];
  wtRoot: WorktreeRoot;
}

/** `ompPrBranch` is `pr-<n>`, the branch of the omp checkout of a same-repository pull request, else null. `isNew` is true for `--new`. */
interface Target {
  branch: string;
  forkPr: string | null;
  isNew: boolean;
  ompPrBranch: string | null;
  path: string;
  pr: string | null;
}

/** `owner` is the {@link worktreeOwner} of `path`, or `main` for the main checkout. `carried` lists the hard-to-rebuild files that a rebuilt relocation copied into the worktree, and is empty otherwise. `kind` is as in {@link CreateResult}. */
interface Placed {
  branch: string;
  carried: string[];
  kind: WorktreeKind | null;
  owner: Owner;
  path: string;
  status: CreateStatus;
}

/** How to add a worktree: at `start`, detached or on `newBranch` when it is set, with `origin/<newBranch>` as upstream when `track` is true. */
interface AddSpec {
  detach: boolean;
  newBranch: string | null;
  start: string;
  track: boolean;
}

type Source = { branch: string; isNew: boolean } | { pr: string } | IssueSource;

interface CheckedOptions {
  repo: string;
  source: Source;
}

const parse = (args: string[]): Options =>
  parseArgs({
    args,
    options: {
      branch: { type: "string" },
      issue: { type: "string" },
      new: { default: false, type: "boolean" },
      "no-tab": { default: false, type: "boolean" },
      pr: { type: "string" },
      relocate: { default: false, type: "boolean" },
      repo: { type: "string" },
      suggest: { default: false, type: "boolean" },
    },
  }).values;

const checkOptions = (options: Options): CheckedOptions => {
  const { branch, pr, repo } = options;

  if (repo === undefined) {
    throw badArgs("--repo is required");
  }

  if (pr === undefined) {
    if (branch === undefined) {
      throw badArgs("pass one of --branch, --pr or --issue");
    }

    return { repo, source: { branch, isNew: options.new } };
  }

  if (branch !== undefined) {
    throw badArgs("pass one of --branch, --pr or --issue");
  }

  if (options.new) {
    throw badArgs("--new does not apply to --pr");
  }

  if (!/^[1-9]\d*$/u.test(pr)) {
    throw badArgs(`bad pull request number ${pr}`);
  }

  return { repo, source: { pr } };
};

const pullRequestTarget = async (ctx: Context, pr: string): Promise<Target> => {
  const repoRef = ctx.origin.github;

  if (repoRef === null) {
    throw badArgs("--pr needs a GitHub origin");
  }

  const view = await ghMust(
    "pr",
    "view",
    pr,
    "--repo",
    nameWithOwner(repoRef),
    "--json",
    "number,headRefName,isCrossRepository"
  );

  // SAFETY: `gh pr view --json` prints the fields that its `--json` flag names.
  const { headRefName, isCrossRepository } = JSON.parse(view) as Pick<
    GhPullRequest,
    "headRefName" | "isCrossRepository"
  >;

  if (isCrossRepository) {
    const branch = `pr-${pr}`;

    return {
      branch,
      pr,
      forkPr: pr,
      isNew: false,
      ompPrBranch: null,
      path: worktreePath(ctx.wtRoot, ctx.repoName, branch),
    };
  }

  return {
    branch: headRefName,
    forkPr: null,
    isNew: false,
    ompPrBranch: `pr-${pr}`,
    path: worktreePath(ctx.wtRoot, ctx.repoName, headRefName),
    pr,
  };
};

const sourceTarget = async (ctx: Context, source: Source): Promise<Target> => {
  if ("issue" in source) {
    return await sourceTarget(
      ctx,
      await chooseIssueBranch(source, ctx.checkouts, ctx.config)
    );
  }

  if ("branch" in source) {
    return {
      branch: source.branch,
      forkPr: null,
      isNew: source.isNew,
      ompPrBranch: null,
      path: worktreePath(ctx.wtRoot, ctx.repoName, source.branch),
      pr: null,
    };
  }

  return await pullRequestTarget(ctx, source.pr);
};

const startPoint = async (ctx: Context): Promise<string> => {
  const name = await defaultBranch(ctx.root, ctx.origin.github);

  return ctx.origin.present ? `origin/${name}` : name;
};

const checkBranch = async (ctx: Context, target: Target): Promise<void> => {
  await requireBranchName(ctx.root, target.branch);

  if (
    target.isNew &&
    ((await hasRef(ctx.root, `refs/heads/${target.branch}`)) ||
      (await hasRef(ctx.root, `refs/remotes/origin/${target.branch}`)))
  ) {
    throw badArgs(`branch ${target.branch} already exists`);
  }
};

const addSpec = async (ctx: Context, target: Target): Promise<AddSpec> => {
  if (target.forkPr !== null) {
    return {
      detach: true,
      newBranch: null,
      start: await startPoint(ctx),
      track: false,
    };
  }

  if (target.isNew) {
    return {
      detach: false,
      newBranch: target.branch,
      start: await startPoint(ctx),
      track: false,
    };
  }

  if (await hasRef(ctx.root, `refs/heads/${target.branch}`)) {
    return {
      detach: false,
      newBranch: null,
      start: target.branch,
      track: false,
    };
  }

  if (await hasRef(ctx.root, `refs/remotes/origin/${target.branch}`)) {
    return {
      detach: false,
      newBranch: target.branch,
      start: `origin/${target.branch}`,
      track: true,
    };
  }

  if (target.pr === null) {
    throw badArgs(`no branch ${target.branch}; pass --new to create it`);
  }

  if (ctx.fetchWarning === null) {
    throw badArgs(
      `branch ${target.branch} of pull request ${target.pr} is not on origin; it may have been deleted`
    );
  }

  throw new CliError(
    "git_failed",
    `no branch ${target.branch} of pull request ${target.pr} locally or on origin; ${ctx.fetchWarning}`
  );
};

const addArgs = (spec: AddSpec): string[] => [
  ...(spec.detach ? ["--detach"] : []),
  ...(spec.newBranch === null ? [] : ["-b", spec.newBranch]),
];

/**
 * Adds the worktree with `omp worktree add` when `ctx.clone` is the omp binary, else with `git worktree add`. In clone mode,
 * `git branch` makes a new branch first: it sets the same upstream as `git worktree add -b`, and omp then checks out that branch.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The worktree to add, with its branch and path.
 * @param spec - The start point, branch and upstream of the new worktree.
 */
const addWith = async (
  ctx: Context,
  target: Target,
  spec: AddSpec
): Promise<void> => {
  if (ctx.clone === null) {
    await gitMust(
      ctx.root,
      "worktree",
      "add",
      ...(spec.track ? ["--track"] : []),
      ...addArgs(spec),
      "--",
      target.path,
      spec.start
    );

    return;
  }

  if (spec.newBranch === null) {
    ctx.warnings.push(
      ...(await ompWorktreeAdd(ctx.clone, ctx.root, [
        ...addArgs(spec),
        target.path,
        spec.start,
      ]))
    );

    return;
  }

  await gitMust(
    ctx.root,
    "branch",
    ...(spec.track ? ["--track"] : []),
    spec.newBranch,
    spec.start
  );

  try {
    ctx.warnings.push(
      ...(await ompWorktreeAdd(ctx.clone, ctx.root, [
        target.path,
        spec.newBranch,
      ]))
    );
  } catch (error) {
    await gitMust(ctx.root, "branch", "-D", spec.newBranch);
    throw error;
  }
};

/**
 * Throws `not_managed` when the main checkout keeps its git folder elsewhere, and `path_conflict` when a file or folder is at the path of `target`.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The worktree that `create` makes.
 */
const assertPlaceable = async (ctx: Context, target: Target): Promise<void> => {
  await requireLinkable(ctx.root);

  if (lstatSync(target.path, { throwIfNoEntry: false })) {
    throw pathConflict(target.path, target.branch);
  }
};

/**
 * Adds the worktree of `target`, through omp when `ctx.clone` is the omp binary. A fork pull request gets a detached worktree, then `gh pr checkout`.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The worktree to add, with its branch and path.
 */
const addWorktree = async (ctx: Context, target: Target): Promise<void> => {
  await assertPlaceable(ctx, target);
  makeTernWtHome(target.path);
  await addWith(ctx, target, await addSpec(ctx, target));

  if (target.forkPr === null) {
    return;
  }

  try {
    await ghMustWith(
      { cwd: target.path },
      "pr",
      "checkout",
      target.forkPr,
      "--branch",
      target.branch
    );
  } catch (error) {
    await gitMust(ctx.root, "worktree", "remove", "--force", target.path);
    throw error;
  }
};

/**
 * Updates the submodules of the worktree at `dir`, and adds their warnings to `ctx.warnings`.
 *
 * @param ctx - The context of the `create` run that collects the warnings.
 * @param dir - The folder of the worktree.
 */
const updateWorktreeSubmodules = async (
  ctx: Context,
  dir: string
): Promise<void> => {
  ctx.warnings.push(...(await updateSubmodules(ctx.root, dir)));
};

/**
 * A {@link Placed} on `branch` that carried no files.
 *
 * @param branch - The branch of the worktree.
 * @param place - The other fields of the worktree, without `branch` and `carried`.
 * @returns The worktree with its path and branch, and an empty `carried` list.
 */
const placedOn = (
  branch: string,
  place: Omit<Placed, "branch" | "carried">
): Placed => ({ branch, carried: [], ...place });

/**
 * Reuses the omp checkout of the same-repository pull request of `target`: an omp-owned worktree on branch `pr-<n>`, when the `ompPrHeadRef`
 * that omp records in the git config of that branch is the head branch of the pull request, or when that key is not set. Null when there is none.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The worktree of the pull request.
 * @param listed - The worktrees that git lists for the repository.
 * @returns The reused omp checkout, or null when there is none.
 */
const reuseOmpPrCheckout = async (
  ctx: Context,
  target: Target,
  listed: Worktree[]
): Promise<Placed | null> => {
  const branch = target.ompPrBranch;

  const found = listed.find(
    (worktree) =>
      worktree.branch === branch &&
      !worktree.prunable &&
      worktreeOwner(ctx.wtRoot, ctx.root, worktree.path) === "omp"
  );

  if (branch === null || !found) {
    return null;
  }

  const headRef = await gitRun(
    ctx.root,
    "config",
    "--get",
    `branch.${branch}.ompPrHeadRef`
  );

  return headRef.status !== 0 || headRef.stdout.trim() === target.branch
    ? placedOn(branch, {
        kind: "linked",
        owner: "omp",
        path: found.path,
        status: "reused",
      })
    : null;
};

/**
 * The `git switch` arguments that put a checkout opened at the commit of `spec.start` on its branch. They pass `<start>`, so `branch.autoSetupMerge` gives `--new` the upstream that `git worktree add -b` gives.
 *
 * @param spec - The start point, branch and upstream of the new worktree.
 * @returns The arguments that `git switch` gets.
 */
const switchArgs = (spec: AddSpec): string[] =>
  spec.newBranch === null
    ? [spec.start]
    : [...(spec.track ? ["--track"] : []), "-c", spec.newBranch, spec.start];

/**
 * Gives the checkout for `target`, and writes nothing to the main checkout. It reuses the checkout that is on the branch. Else it finishes the
 * detached checkout with the name of `target` that an earlier `create` left. Else it opens a checkout of the main checkout at the start commit
 * and puts it on the branch. It holds the lock of the checkout name from the lookup to the end of the branch step.
 *
 * @param ctx - The context of the `create` run.
 * @param bin - The path of the ovnfs binary.
 * @param target - The worktree to make, with its branch and path.
 * @returns The reused or new checkout of the branch.
 */
const placeCheckout = async (
  ctx: Context,
  bin: string,
  target: Target
): Promise<Placed> =>
  await holdCheckout<Placed>(
    checkoutName(ctx.root, target.branch),
    async (name) => {
      const found = await reusableCheckout(
        ctx.checkouts,
        ctx.root,
        name,
        target.branch
      );

      if (found !== null && "reuse" in found) {
        if (target.isNew) {
          throw badArgs(`branch ${target.branch} already exists`);
        }

        return placedOn(target.branch, {
          kind: "checkout",
          owner: "tern",
          path: found.reuse.path,
          status: "reused",
        });
      }

      const spec = await addSpec(ctx, target);

      const step = async (at: string): Promise<void> => {
        await (target.forkPr === null
          ? gitMust(at, "switch", ...switchArgs(spec))
          : ghMustWith(
              { cwd: at },
              "pr",
              "checkout",
              target.forkPr,
              "--branch",
              target.branch
            ));
      };

      const place = {
        branch: target.branch,
        isNew: target.isNew,
        ownFetch: target.forkPr !== null,
        start: spec.start,
      };

      const dir =
        found === null
          ? await openCheckoutThen(bin, ctx.root, name, spec.start, step)
          : found.left.path;

      if (found !== null) {
        ctx.warnings.push(...(await finishLeft(ctx.root, dir, place, step)));
      }

      await updateWorktreeSubmodules(ctx, dir);

      return placedOn(target.branch, {
        kind: "checkout",
        owner: "tern",
        path: dir,
        status: "created",
      });
    }
  );

/**
 * Makes the new worktree of `target`: a checkout when ovnfs makes the worktrees, else a linked worktree, through omp in clone mode.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The worktree to make, with its branch and path.
 * @returns The new worktree.
 */
const placeNew = async (ctx: Context, target: Target): Promise<Placed> => {
  if (ctx.ovnfs !== null) {
    return await placeCheckout(ctx, ctx.ovnfs, target);
  }

  await addWorktree(ctx, target);
  await updateWorktreeSubmodules(ctx, target.path);

  return placedOn(target.branch, {
    kind: "linked",
    owner: "tern",
    path: target.path,
    status: "created",
  });
};

const placeWorktree = async (
  ctx: Context,
  target: Target,
  mayRelocate: boolean
): Promise<Placed> => {
  await checkBranch(ctx, target);
  const listed = await worktrees(ctx.root);
  const existing = listed.find((worktree) => worktree.branch === target.branch);

  if (existing?.prunable === true) {
    await gitMust(ctx.root, "worktree", "remove", existing.path);
  }

  if (!existing || existing.prunable) {
    return (
      (await reuseOmpPrCheckout(ctx, target, listed)) ??
      (await placeNew(ctx, target))
    );
  }

  const samePath =
    isUnder(existing.path, target.path) && isUnder(target.path, existing.path);

  if (
    samePath ||
    worktreeOwner(ctx.wtRoot, ctx.root, existing.path) === "omp"
  ) {
    return placedOn(target.branch, {
      kind: "linked",
      owner: samePath ? "tern" : "omp",
      path: samePath ? target.path : existing.path,
      status: "reused",
    });
  }

  if (existing.main) {
    return placedOn(target.branch, {
      kind: null,
      owner: "main",
      path: existing.path,
      status: "reused",
    });
  }

  if (!mayRelocate) {
    throw new CliError(
      "worktree_exists_elsewhere",
      `${target.branch} has a worktree at ${existing.path}; pass --relocate to move it to ${target.path}`,
      {
        existing: existing.path,
        target: target.path,
      }
    );
  }

  await assertPlaceable(ctx, target);

  const site = {
    rebuildable: rebuildableSegments(ctx.config, ctx.origin.github),
    root: ctx.root,
  };

  const relocated = await relocate(site, target, existing, async () => {
    await addWorktree({ ...ctx, clone: null }, { ...target, isNew: false });
  });

  ctx.warnings.push(...relocated.warnings);

  return {
    ...placedOn(target.branch, {
      kind: "linked",
      owner: "tern",
      path: target.path,
      status: "relocated",
    }),
    carried: relocated.carried,
  };
};

const openTab = async (ctx: Context, placed: Placed): Promise<CreatedTab> => {
  const listing = await ls();
  const existingBlock = blocksUnder(listing, placed.path).at(0);

  if (existingBlock) {
    await focus(existingBlock.block.id);

    return {
      block: existingBlock.block.id,
      opened: false,
      session: existingBlock.session.name,
    };
  }

  const session = await sessionForRepo(listing, ctx.root, ctx.checkouts);

  const block =
    session === null
      ? await newSession(ctx.repoName, placed.path)
      : await newTab(session.name, placed.path);

  await rename(block, placed.branch);

  return { block, opened: true, session: session?.name ?? ctx.repoName };
};

const tryOpenTab = async (
  ctx: Context,
  placed: Placed
): Promise<CreatedTab | null> => {
  try {
    return await openTab(ctx, placed);
  } catch (error) {
    if (error instanceof CliError) {
      ctx.warnings.push(`tab not opened: ${error.message}`);

      return null;
    }

    throw error;
  }
};

/**
 * The setup commands of the repository as one line, with ` && ` between them. Null unless the worktree is new and the options file lists commands for the name with owner of its GitHub origin.
 *
 * @param ctx - The context of the `create` run.
 * @param status - How `create` got the worktree.
 * @returns The setup line, or null when there are no setup commands to run.
 */
const setupLine = (ctx: Context, status: CreateStatus): string | null => {
  const repoRef = status === "created" ? ctx.origin.github : null;
  const commands = repoRef === null ? [] : setupCommands(ctx.config, repoRef);

  return commands.length === 0 ? null : commands.join(" && ");
};

/**
 * Types `line` into the tab that `create` opened when its shell shows the prompt. Gives true when it typed the line. Without a tab it adds no warning: the caller types the line.
 * A tab that was open before, no prompt in {@link SETUP_PROMPT_SECONDS} and a Tern failure each add a warning and keep the worktree.
 *
 * @param ctx - The context of the `create` run that collects the warnings.
 * @param line - The setup commands as one line.
 * @param tab - The Tern tab of the worktree, or null when there is no tab.
 * @returns True when `create` typed the line into the tab.
 */
const typeSetup = async (
  ctx: Context,
  line: string,
  tab: CreatedTab | null
): Promise<boolean> => {
  if (tab === null) {
    return false;
  }

  if (!tab.opened) {
    ctx.warnings.push("setup not run: the tab was open before");

    return false;
  }

  try {
    if (!(await waitForPrompt(tab.block, SETUP_PROMPT_SECONDS))) {
      ctx.warnings.push(
        `setup not run: no shell prompt in ${SETUP_PROMPT_SECONDS} s`
      );

      return false;
    }

    await typeInto(tab.block, line);

    return true;
  } catch (error) {
    // SAFETY: `waitForPrompt` and `typeInto` throw a CliError only.
    ctx.warnings.push(`setup not run: ${(error as CliError).message}`);

    return false;
  }
};

/**
 * `create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]`,
 * or `create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]`:
 * creates or reuses the tern-managed worktree of a branch, an issue or a pull request, and opens or focuses its Tern tab. `--suggest` gives the issue branch and changes nothing.
 * An omp-owned worktree of the branch opens where it is, and so do the omp checkout of a same-repository pull request, on branch `pr-<n>`, and the main checkout.
 * omp clone mode, the omp setting `worktree.clone` in the repository, makes new worktrees through omp.
 * When ovnfs makes the worktrees (`checkout: "auto"` and `ovnfs` found), each new worktree is a checkout of the main checkout, and clone mode does not apply.
 *
 * @param args - The command line arguments of `create`.
 * @returns The result of `create`, or the suggested issue branch for `--suggest`.
 */
export const run = async (
  args: string[]
): Promise<CreateResult | SuggestedIssue> => {
  const options = parse(args);
  const config = loadConfig();
  let listing: Promise<OvnfsCheckout[]> | undefined;

  const loadCheckouts = async (): Promise<OvnfsCheckout[]> => {
    listing ??= knownCheckouts(config);

    return await listing;
  };

  const start = await issueStart(options, config, loadCheckouts);

  if (start !== null && "suggestion" in start) {
    return start.suggestion;
  }

  const { repo, source } = start?.checked ?? checkOptions(options);
  const ovnfs = checkoutBackend(config);
  const checkouts = await loadCheckouts();
  const root = await requireRepoRoot(sourceDirOf(checkouts, repo));

  const [wtRoot, probe, origin] = await Promise.all([
    worktreeRoot(),
    ompSettings(root),
    readOrigin(root),
  ]);

  const fetchWarning = origin.present ? await fetchOrigin(root, true) : null;

  const warnings = [
    ...(start?.warnings ?? []),
    probe.warning,
    fetchWarning,
  ].filter((warning) => warning !== null);

  const clone = probe.settings?.clone === true ? probe.omp : null;

  const ctx: Context = {
    checkouts,
    clone,
    config,
    fetchWarning,
    origin,
    ovnfs,
    root,
    warnings,
    wtRoot,
    repoName: path.basename(root),
  };

  const target = await sourceTarget(ctx, source);
  const placed = await placeWorktree(ctx, target, options.relocate);

  const issued =
    "issue" in source
      ? await recordIssue(source, placed.path, placed.branch)
      : {};

  const tab = options["no-tab"] ? null : await tryOpenTab(ctx, placed);
  const line = setupLine(ctx, placed.status);

  const setup =
    line === null ? null : { line, typed: await typeSetup(ctx, line, tab) };

  return {
    ...placed,
    ...issued,
    repo: root,
    setup,
    tab,
    warnings: ctx.warnings,
  };
};
