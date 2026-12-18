import { warnOnCliError } from "@/commands/remove/context.ts";
import type { BranchKept, Context } from "@/commands/remove/context.ts";
import type { Teardown } from "@/config/config.ts";
import { commitIfAny, fetchOrigin, gitRun, isAncestor } from "@/git/git.ts";
import { defaultBranch, listPullRequests } from "@/github/github.ts";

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

/**
 * Applies the teardown policy to the local `branch` of the main checkout: it keeps the branch, or deletes it with `git branch -D`.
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
export const checkoutStep = async (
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
export const deleteBranchAt = async (
  ctx: Context,
  branch: string,
  tip: string
): Promise<BranchKept | null> =>
  (await commitIfAny(ctx.root, `refs/heads/${branch}`)) === tip
    ? await deleteBranch(ctx, branch)
    : keepBranch(ctx, branch, "it moved during the teardown");
