import { lstatSync } from "node:fs";

import type {
  Context,
  Target,
  Placed,
  AddSpec,
  Source,
} from "@/commands/create/types.ts";
import {
  makeTernWtHome,
  pathConflict,
  worktreeOwner,
  worktreePath,
} from "@/config/paths/paths.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import { nameWithOwner } from "@/core/repo-ref/repo-ref.ts";
import { git, hasRef, requireBranchName } from "@/git/git.ts";
import { requireLinkable } from "@/git/layout/layout.ts";
import { updateSubmodules } from "@/git/submodules/submodules.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";
import { defaultBranch, gh } from "@/github/github.ts";
import type { GhPullRequest } from "@/github/github.ts";
import { chooseIssueBranch } from "@/github/issue.ts";
import { ompWorktreeAdd } from "@/omp/omp.ts";

const pullRequestTarget = async (ctx: Context, pr: string) => {
  const repoRef = ctx.origin.github;

  if (repoRef === null) {
    throw badArgs("--pr needs a GitHub origin");
  }

  const view = await gh.must([
    "pr",
    "view",
    pr,
    "--repo",
    nameWithOwner(repoRef),
    "--json",
    "number,headRefName,isCrossRepository",
  ]);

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

/**
 * Throws `bad_args` when the branch of `target` is not a valid branch name, or when `--new` names a branch that is local or on `origin`.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The branch and the path of the worktree.
 */
export const checkBranch = async (ctx: Context, target: Target) => {
  await requireBranchName(ctx.root, target.branch);

  if (
    target.isNew &&
    ((await hasRef(ctx.root, `refs/heads/${target.branch}`)) ||
      (await hasRef(ctx.root, `refs/remotes/origin/${target.branch}`)))
  ) {
    throw badArgs(`branch ${target.branch} already exists`);
  }
};

/**
 * The start point and the branch flags for a new worktree of `target`. Throws when the branch is not local, not on `origin` and not new.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The branch and the path of the worktree.
 * @returns The start point, the new branch or null, and the detach and track flags.
 */
export const addSpec = async (ctx: Context, target: Target) => {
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
    await git.must([
      "-C",
      ctx.root,
      "worktree",
      "add",
      ...(spec.track ? ["--track"] : []),
      ...addArgs(spec),
      "--",
      target.path,
      spec.start,
    ]);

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

  await git.must([
    "-C",
    ctx.root,
    "branch",
    ...(spec.track ? ["--track"] : []),
    spec.newBranch,
    spec.start,
  ]);

  try {
    ctx.warnings.push(
      ...(await ompWorktreeAdd(ctx.clone, ctx.root, [
        target.path,
        spec.newBranch,
      ]))
    );
  } catch (error) {
    await git.must(["-C", ctx.root, "branch", "-D", spec.newBranch]);
    throw error;
  }
};

/**
 * Throws when the repository cannot have a linked worktree, or when a file or folder is at the path of `target`.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The branch and the path of the worktree.
 */
export const assertPlaceable = async (ctx: Context, target: Target) => {
  await requireLinkable(ctx.root);

  if (lstatSync(target.path, { throwIfNoEntry: false })) {
    throw pathConflict(target.path, target.branch);
  }
};

/**
 * Adds a linked worktree at the path of `target`, with git or in omp clone mode with omp. A fork pull request then gets `gh pr checkout`.
 * When that fails, the new worktree is removed.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The branch and the path of the worktree.
 */
export const addWorktree = async (ctx: Context, target: Target) => {
  await assertPlaceable(ctx, target);
  makeTernWtHome(target.path);
  await addWith(ctx, target, await addSpec(ctx, target));

  if (target.forkPr === null) {
    return;
  }

  try {
    await gh.must(
      ["pr", "checkout", target.forkPr, "--branch", target.branch],
      { cwd: target.path }
    );
  } catch (error) {
    await git.must([
      "-C",
      ctx.root,
      "worktree",
      "remove",
      "--force",
      target.path,
    ]);
    throw error;
  }
};

/**
 * Updates the submodules of the worktree at `dir`, and adds each warning to the warnings of the run.
 *
 * @param ctx - The context of the `create` run.
 * @param dir - The folder of the worktree.
 */
export const updateWorktreeSubmodules = async (ctx: Context, dir: string) => {
  ctx.warnings.push(...(await updateSubmodules(ctx.root, dir)));
};

/**
 * The {@link Placed} result of a worktree on `branch` that carried no file.
 *
 * @param branch - The branch of the worktree.
 * @param place - The type, the owner, the path and the status of the worktree.
 * @returns The result with an empty `carried` list.
 */
export const placedOn = (
  branch: string,
  place: Omit<Placed, "branch" | "carried">
) => ({ branch, carried: [], ...place });

/**
 * The omp checkout of a same-repository pull request on branch `pr-<n>`, when the `ompPrHeadRef` of that branch is the head branch of the
 * pull request or is not set. Else null.
 *
 * @param ctx - The context of the `create` run.
 * @param target - The branch and the path of the worktree.
 * @param listed - The worktrees of the repository.
 * @returns The reused omp checkout, or null.
 */
export const reuseOmpPrCheckout = async (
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

  const headRef = await git.run([
    "-C",
    ctx.root,
    "config",
    "--get",
    `branch.${branch}.ompPrHeadRef`,
  ]);

  return headRef.status !== 0 || headRef.stdout.trim() === target.branch
    ? placedOn(branch, {
        kind: "linked",
        owner: "omp",
        path: found.path,
        status: "reused",
      })
    : null;
};
