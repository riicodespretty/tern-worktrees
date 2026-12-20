import { warnOnCliError } from "@/commands/remove/context.ts";
import type { BranchKept, Context } from "@/commands/remove/context.ts";
import type { Teardown } from "@/config/config.ts";
import { commitIfAny, fetchOrigin, git, isAncestor } from "@/git/git.ts";
import { defaultBranch, listPullRequests } from "@/github/github.ts";

interface MergeSite {
  dir: string;
  tip: string;
}

const hasMergedPullRequest = async (
  ctx: Context,
  branch: string,
  site: MergeSite
) => {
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

const isMerged = async (ctx: Context, branch: string, site: MergeSite) => {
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

const keptByPolicy = async (
  ctx: Context,
  teardown: Teardown,
  branch: string,
  site: MergeSite
) => {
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

const keepBranch = (ctx: Context, branch: string, reason: string) => {
  ctx.warnings.unshift(`branch ${branch} not deleted: ${reason}`);

  const kept: BranchKept = "not_deleted";

  return kept;
};

const deleteBranch = async (ctx: Context, branch: string) => {
  const deletion = await git.run([
    "-C",
    ctx.root,
    "branch",
    "-D",
    "--",
    branch,
  ]);

  return deletion.status === 0
    ? null
    : keepBranch(ctx, branch, deletion.stderr.trim());
};

/**
 * Applies the teardown policy to the local `branch` of the main checkout: it keeps the branch, or deletes it with `git branch -D`.
 *
 * The merge check fetches `origin` where it tests the tip, and reads the default branch in the main checkout, with the current branch of the
 * main checkout as the fallback of that read. The tip is merged when the default branch of `origin` holds it, or when the head of a merged pull
 * request of the branch holds it. A branch that the check finds not merged is kept with the warning `kept local branch <branch>: not merged`. A
 * branch that git refuses to delete is kept with the warning `branch <branch> not deleted: <reason>`, and gives `not_deleted`.
 *
 * @param ctx - The state of the removal, with the main checkout, the origin and the warnings.
 * @param teardown - The teardown policy from the config.
 * @param branch - The name of the local branch.
 * @returns Null when `remove` deleted the branch, or why it kept it.
 */
export const applyPolicy = async (
  ctx: Context,
  teardown: Teardown,
  branch: string
) =>
  (await keptByPolicy(ctx, teardown, branch, {
    dir: ctx.root,
    tip: `refs/heads/${branch}`,
  })) ?? (await deleteBranch(ctx, branch));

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
export const checkoutStep = async (
  ctx: Context,
  teardown: Teardown,
  branch: string
) => {
  const tip = await commitIfAny(ctx.root, `refs/heads/${branch}`);

  if (tip === null) {
    const unknownBranch: CheckoutStep = { kept: null };

    return unknownBranch;
  }

  if (teardown !== "worktree" && !(await isAncestor(ctx.target, tip, "HEAD"))) {
    const movedTip: CheckoutStep = {
      kept: keepBranch(
        ctx,
        branch,
        "the main checkout has commits on it that the checkout does not hold"
      ),
    };

    return movedTip;
  }

  const kept = await keptByPolicy(ctx, teardown, branch, {
    dir: ctx.target,
    tip: "HEAD",
  });

  const step: CheckoutStep = kept === null ? { branch, tip } : { kept };

  return step;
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
export const deleteBranchAt = async (
  ctx: Context,
  branch: string,
  tip: string
) =>
  (await commitIfAny(ctx.root, `refs/heads/${branch}`)) === tip
    ? await deleteBranch(ctx, branch)
    : keepBranch(ctx, branch, "it moved during the teardown");
