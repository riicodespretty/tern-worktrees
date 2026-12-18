import { CliError } from "@/core/proc.ts";
import type { Origin } from "@/github/github.ts";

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

/** The parsed flags of `remove` and `target`, the path of the worktree or checkout to remove. */
export interface Options {
  "close-busy-tabs": boolean;
  force: boolean;
  "keep-tab": boolean;
  target: string;
}

/** The state of one `remove` run: the origin and the main checkout `root` of the repository, the `target` folder, and the warnings of the output. */
export interface Context {
  origin: Origin;
  root: string;
  target: string;
  warnings: string[];
}

/**
 * Runs `action` and gives its result. When it throws a CliError, it adds the warning `<label>: <message>` and gives `fallback`. It throws each other error again.
 *
 * @param ctx - The state of the removal that collects the warnings.
 * @param label - The start of the warning.
 * @param fallback - The result when `action` throws a CliError.
 * @param action - The step to run.
 * @returns The result of `action`, or `fallback`.
 */
export const warnOnCliError = async <T>(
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
