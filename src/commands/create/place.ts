import { lstatSync } from "node:fs";

import type {
  Context,
  Target,
  Placed,
  AddSpec,
  Source,
} from "@/commands/create/types.ts";
import { rebuildableSegments } from "@/config/config.ts";
import {
  isUnder,
  makeTernWtHome,
  pathConflict,
  worktreeOwner,
  worktreePath,
} from "@/config/paths.ts";
import { badArgs, CliError } from "@/core/proc.ts";
import { nameWithOwner } from "@/core/repo-ref.ts";
import {
  gitMust,
  gitRun,
  hasRef,
  requireBranchName,
  worktrees,
} from "@/git/git.ts";
import type { Worktree } from "@/git/git.ts";
import { requireLinkable } from "@/git/layout.ts";
import { updateSubmodules } from "@/git/submodules.ts";
import { defaultBranch, ghMust, ghMustWith } from "@/github/github.ts";
import type { GhPullRequest } from "@/github/github.ts";
import { chooseIssueBranch } from "@/github/issue.ts";
import { ompWorktreeAdd } from "@/omp/omp.ts";
import {
  finishLeft,
  holdCheckout,
  openCheckoutThen,
} from "@/ovnfs/checkout-place.ts";
import { checkoutName, reusableCheckout } from "@/ovnfs/ovnfs.ts";
import { relocate } from "@/worktree/relocate.ts";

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

/**
 * The {@link Target} of `source`: the branch, the pull request and the worktree path. An issue first gets its branch name.
 *
 * @param ctx - The context of the `create` run.
 * @param source - The branch, the pull request or the issue that `create` starts from.
 * @returns The target of the worktree.
 */
export const sourceTarget = async (
  ctx: Context,
  source: Source
): Promise<Target> => {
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

/**
 * Gives `target` a linked worktree. It reuses a worktree of the branch at the target path, of omp or of the main checkout, adds a new one, or
 * relocates a worktree from elsewhere when `mayRelocate` is true. Throws `worktree_exists_elsewhere` when `mayRelocate` is false.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The branch and the path of the worktree.
 * @param mayRelocate - True for `--relocate`.
 * @returns The worktree of `target`.
 */
export const placeWorktree = async (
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
