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
import { badArgs, CliError } from "@/core/proc/proc.ts";
import { nameWithOwner } from "@/core/repo-ref/repo-ref.ts";
import { gitMust, gitRun, hasRef, requireBranchName } from "@/git/git.ts";
import { requireLinkable } from "@/git/layout/layout.ts";
import { updateSubmodules } from "@/git/submodules/submodules.ts";
import { worktrees } from "@/git/worktrees/worktrees.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";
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

const pullRequestTarget = async (ctx: Context, pr: string) => {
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
export const sourceTarget = async (ctx: Context, source: Source) => {
  if ("issue" in source) {
    const target: Target = await sourceTarget(
      ctx,
      await chooseIssueBranch(source, ctx.checkouts, ctx.config)
    );

    return target;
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

const startPoint = async (ctx: Context) => {
  const name = await defaultBranch(ctx.root, ctx.origin.github);

  return ctx.origin.present ? `origin/${name}` : name;
};

const checkBranch = async (ctx: Context, target: Target) => {
  await requireBranchName(ctx.root, target.branch);

  if (
    target.isNew &&
    ((await hasRef(ctx.root, `refs/heads/${target.branch}`)) ||
      (await hasRef(ctx.root, `refs/remotes/origin/${target.branch}`)))
  ) {
    throw badArgs(`branch ${target.branch} already exists`);
  }
};

const addSpec = async (ctx: Context, target: Target) => {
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

const addArgs = (spec: AddSpec) => [
  ...(spec.detach ? ["--detach"] : []),
  ...(spec.newBranch === null ? [] : ["-b", spec.newBranch]),
];

const addWith = async (ctx: Context, target: Target, spec: AddSpec) => {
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

const assertPlaceable = async (ctx: Context, target: Target) => {
  await requireLinkable(ctx.root);

  if (lstatSync(target.path, { throwIfNoEntry: false })) {
    throw pathConflict(target.path, target.branch);
  }
};

const addWorktree = async (ctx: Context, target: Target) => {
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

const updateWorktreeSubmodules = async (ctx: Context, dir: string) => {
  ctx.warnings.push(...(await updateSubmodules(ctx.root, dir)));
};

const placedOn = (
  branch: string,
  place: Omit<Placed, "branch" | "carried">
) => ({ branch, carried: [], ...place });

const reuseOmpPrCheckout = async (
  ctx: Context,
  target: Target,
  listed: Worktree[]
) => {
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

const switchArgs = (spec: AddSpec) =>
  spec.newBranch === null
    ? [spec.start]
    : [...(spec.track ? ["--track"] : []), "-c", spec.newBranch, spec.start];

const placeCheckout = async (ctx: Context, bin: string, target: Target) =>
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

      const step = async (at: string) => {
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

const placeNew = async (ctx: Context, target: Target) => {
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
 * A same-repository pull request reuses the omp checkout on branch `pr-<n>` when the `ompPrHeadRef` that omp records in the git config of that
 * branch is the head branch of the pull request, or when that key is not set. A new worktree is a checkout when ovnfs makes the worktrees, else
 * a linked worktree. In omp clone mode, `omp worktree add` adds it, and `git branch` makes a new branch first: it sets the same upstream as
 * `git worktree add -b`, and omp then checks out that branch. A fork pull request gets a detached worktree, then `gh pr checkout`.
 *
 * A checkout writes nothing to the main checkout. It reuses the checkout on the branch, else it finishes the detached checkout with the name of
 * `target` that an earlier `create` left, else it opens a checkout at the start commit and puts it on the branch with `git switch`. The switch
 * passes the start point, so `branch.autoSetupMerge` gives `--new` the upstream that `git worktree add -b` gives. It holds the lock of the
 * checkout name ({@link holdCheckout}) from the lookup to the end of the branch step.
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
) => {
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
