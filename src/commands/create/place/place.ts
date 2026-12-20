import {
  addSpec,
  addWorktree,
  assertPlaceable,
  checkBranch,
  placedOn,
  reuseOmpPrCheckout,
  updateWorktreeSubmodules,
} from "@/commands/create/place/add/add.ts";
import type {
  Context,
  Target,
  Placed,
  AddSpec,
} from "@/commands/create/types.ts";
import { rebuildableSegments } from "@/config/config.ts";
import { isUnder, worktreeOwner } from "@/config/paths/paths.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import { gitMust } from "@/git/git.ts";
import { worktrees } from "@/git/worktrees/worktrees.ts";
import { ghMustWith } from "@/github/github.ts";
import {
  finishLeft,
  holdCheckout,
  openCheckoutThen,
} from "@/ovnfs/checkout-place.ts";
import { checkoutName, reusableCheckout } from "@/ovnfs/ovnfs.ts";
import { relocate } from "@/worktree/relocate.ts";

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
