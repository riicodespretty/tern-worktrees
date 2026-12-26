import path from "node:path";

import type { RemoveArgs, RemoveFacts } from "@/commands/remove/facts.ts";
import type { Config } from "@/config/config.ts";
import type { BackgroundStep, Plan, Step } from "@/core/plan.ts";
import { CliError } from "@/core/proc/proc.ts";
import { lostWork } from "@/worktree/work-to-lose.ts";

/**
 * Why `remove` kept the branch.
 *
 * - `policy`: the teardown policy is `worktree`.
 * - `not_merged`: the branch is not merged, or the merge check failed.
 * - `not_deleted`: `git branch -D` failed, the branch moved during the teardown, or, for a checkout, the branch in the main
 *   checkout has commits that the checkout does not contain.
 */
export type BranchKept = "not_deleted" | "not_merged" | "policy";

/**
 * The output of `remove`. `repo` is the main checkout of the removed worktree. `branchKept` is null when `remove` deleted the branch, and for a detached `HEAD`.
 * `branchDeleted` is also true for a checkout when the main checkout does not have its branch: that branch was only in the checkout, and `ovnfs rm` removed it.
 */
export interface RemoveResult {
  branch: string | null;
  branchDeleted: boolean;
  branchKept: BranchKept | null;
  closedBlocks: number[];
  removed: string;
  repo: string;
  warnings: string[];
}

/**
 * What `remove` does to the branch after the removal: keep it with `kept`, delete it while it points at `at`, or first ask the network if
 * the commit `test` is merged and then delete it or keep it as `not_merged`.
 */
export type BranchStep =
  | { kind: "keep"; kept: BranchKept | null }
  | { kind: "delete"; at: string | null }
  | { kind: "ask-remote"; at: string | null; test: string };

/** The fields of the {@link RemoveResult} that the plan gives. The runner adds the branch result and the closed blocks. */
export type Planned = Pick<
  RemoveResult,
  "branch" | "removed" | "repo" | "warnings"
>;

/**
 * The plan of `remove`, and its branch step. With `--force`, the plan of a linked worktree has no steps, because the runner
 * forces the removal.
 *
 * `check` is set when the plan moves the worktree to the trash folder. After that move, the runner reads the work to lose of
 * `entry`, and its `HEAD` from the file `headFile`. If `HEAD` is no longer `tip`, a commit was made on the detached `HEAD`. `tip`
 * is null for a worktree that was already detached, and the runner then does not look for a new commit.
 *
 * If the runner finds neither work nor a new commit, it adds the {@link sweepStep} of `entry` to `sweep`. Otherwise it brings
 * the worktree back:
 *
 * - For a new commit, it first runs `advance`, which moves the branch from `tip` to that commit.
 * - It runs `lock`, so that no sweep removes the entry, and `back`, which moves the locked entry back to the path of the
 *   worktree. If a file or folder is at that path, or the move fails, the entry stays locked in the trash folder.
 * - After the move, `restore` unlocks the worktree and puts `HEAD` back on the branch.
 * - If there is work to lose, it refuses the teardown. If there is only the new commit, it runs {@link removeStep}.
 *
 * The work that the runner read selects the flag of the {@link sweepStep} or {@link removeStep}. `sweep` removes the stale
 * folders of the trash folder in the background once the removal is done.
 */
export interface RemovePlan {
  plan: Plan<Planned>;
  branch: BranchStep;
  check: {
    entry: string;
    headFile: string;
    tip: string | null;
    advance: Step[];
    back: Step;
    lock: Step;
    restore: Step[];
  } | null;
  sweep: BackgroundStep[];
}

/** The milliseconds after its move during which no other run sweeps a trash entry: the run that moved it can still be checking it. */
export const TRASH_GRACE_MS = 60_000;

const SUBMODULE_REFUSAL =
  "working trees containing submodules cannot be moved or removed";

/** The branch step that keeps the branch with `kept`. */
export const keep = (kept: BranchKept | null) => {
  const step: BranchStep = { kept, kind: "keep" };

  return step;
};

/** The branch step that deletes the branch while it points at `at`. */
export const deleteAt = (at: string | null) => {
  const step: BranchStep = { at, kind: "delete" };

  return step;
};

const branchStep = (config: Config, facts: RemoveFacts, warnings: string[]) => {
  const { branch, located, mainTip } = facts;

  if (branch === null || (located.kind === "checkout" && mainTip === null)) {
    return keep(null);
  }

  if (config.teardown === "worktree") {
    return keep("policy");
  }

  if (!facts.held) {
    warnings.unshift(
      `branch ${branch} not deleted: the main checkout has commits on it that the checkout does not hold`
    );

    return keep("not_deleted");
  }

  if (
    config.teardown === "worktree+merged-branch" &&
    facts.fetch.warning !== null
  ) {
    warnings.push(facts.fetch.warning);
  }

  if (config.teardown === "worktree+branch" || facts.merged) {
    return deleteAt(mainTip);
  }

  const step: BranchStep = {
    at: mainTip,
    kind: "ask-remote",
    test: facts.tip ?? `refs/heads/${branch}`,
  };

  return step;
};

const git = (args: string[]) =>
  ({ args, code: "git_failed", tool: "git" }) satisfies Step;

/**
 * The step that removes the worktree at `target` of the main checkout `root`. git refuses to remove a worktree that contains
 * untracked files. With `untrackedDots` ({@link lostWork} found nothing, but the worktree contains untracked dot files), the
 * step therefore passes one `--force`. git still refuses a locked worktree with one `--force`.
 */
export const removeStep = (
  root: string,
  target: string,
  untrackedDots: boolean
) => {
  const forced = ["-C", root, "worktree", "remove", "--force", target];

  const step: Step = untrackedDots
    ? git(forced)
    : {
        ...git([
          "-C",
          root,
          "-c",
          "status.showUntrackedFiles=all",
          "worktree",
          "remove",
          target,
        ]),
        retry: { args: forced, when: SUBMODULE_REFUSAL },
      };

  return step;
};

/** The background step that deletes the trash entry `entry`, with one `--force` only for `untrackedDots`, as for {@link removeStep}. */
export const sweepStep = (entry: string, untrackedDots: boolean) => {
  const remove = untrackedDots
    ? ["worktree", "remove", "--force", entry]
    : ["-c", "status.showUntrackedFiles=all", "worktree", "remove", entry];

  const step: BackgroundStep = {
    args: ["--git-dir", path.join(entry, ".git"), ...remove],
    cwd: path.dirname(entry),
    tool: "git",
  };

  return step;
};

const branchSteps = (
  target: string,
  on: { branch: string; tip: string } | null
) => {
  if (on === null) {
    return { advance: () => [], attach: [], detach: [], head: null };
  }

  const { branch, tip } = on;
  const ref = `refs/heads/${branch}`;
  const attach = git(["-C", target, "symbolic-ref", "HEAD", ref]);

  const detach: Step = {
    ...git(["-C", target, "update-ref", "--no-deref", "HEAD", tip, tip]),
    undo: attach,
  };

  return {
    advance: (entry: string) => [
      git(["-C", entry, "update-ref", ref, "HEAD", tip]),
    ],
    attach: [attach],
    detach: [detach],
    head: tip,
  };
};

const stepsOf = (facts: RemoveFacts) => {
  const { branch, located, target, tip, trash } = facts;
  const none = { background: [], check: null, sweep: [] };

  if (located.kind === "checkout") {
    const rm: Step = {
      args: ["rm", "--force", located.name],
      code: "ovnfs_failed",
      tool: "ovnfs",
    };

    return { ...none, fallback: null, steps: [rm] };
  }

  if (facts.work === null) {
    return { ...none, fallback: null, steps: [] };
  }

  const { root } = located;
  const on = branch !== null && tip !== null ? { branch, tip } : null;
  const movable = facts.locked === null && facts.work.links.length === 0;

  const trashable =
    trash !== null && movable && (branch === null || on !== null);

  const remove = removeStep(root, target, facts.work.untrackedDots);
  const { advance, attach, detach, head } = branchSteps(target, on);

  const sweep =
    trash === null
      ? []
      : trash.entries
          .filter((entry) => entry.age >= TRASH_GRACE_MS)
          .map((entry) => sweepStep(entry.path, false));

  if (!trashable) {
    return { ...none, fallback: null, steps: [remove], sweep };
  }

  return {
    background: [],
    check: {
      advance: advance(trash.next),
      back: git([
        "-C",
        root,
        "worktree",
        "move",
        "--force",
        "--force",
        trash.next,
        target,
      ]),
      entry: trash.next,
      headFile: path.join(located.gitDir, "HEAD"),
      lock: git([
        "-C",
        root,
        "worktree",
        "lock",
        "--reason",
        `tern-wt remove could not move it back to ${target}`,
        trash.next,
      ]),
      restore: [git(["-C", root, "worktree", "unlock", target]), ...attach],
      tip: head,
    },
    fallback: [remove],
    steps: [
      ...detach,
      git(["-C", root, "worktree", "move", target, trash.next]),
    ],
    sweep,
  };
};

/**
 * Makes the plan of `remove` from `facts`, without starting a process or reading a file. It throws `busy_tabs` for a busy
 * block, then `dirty_worktree` for work to lose (not with `--force`). In a dry run without `--force`, it then throws
 * `git_failed` for a locked worktree, because git refuses to remove one.
 *
 * The plan detaches the `HEAD` of a linked worktree at its tip, so that the branch can be deleted, and moves the worktree to
 * `<worktree root>/.trash/<uuid>` with `git worktree move`. If git refuses the move, for example to a different file system, the
 * plan puts `HEAD` back and falls back to {@link removeStep}. The plan uses {@link removeStep} directly, without the trash
 * folder, for a locked worktree, a worktree with submodule entries, an unborn branch, or a trash folder that is not a plain
 * folder. For a checkout, the plan runs `ovnfs rm --force <name>`.
 *
 * The sweep then clears what a stopped run left. It runs `git worktree remove` without `--force` on every folder that was moved
 * to the trash folder {@link TRASH_GRACE_MS} or more ago, so git keeps a folder that has changes or is locked. The runner adds
 * the step for the folder of this run after its check.
 *
 * For a detached `HEAD`, or a checkout branch that only the checkout has, the branch step has no branch to delete. The policy
 * `worktree` keeps the branch. If the branch in the main checkout has commits that the checkout does not contain, the other
 * policies keep it as `not_deleted` with a warning. Otherwise `worktree+branch` deletes the branch. `worktree+merged-branch`
 * deletes it if local data shows that it is merged, else asks the network.
 */
export const planRemove = (
  args: RemoveArgs,
  config: Config,
  facts: RemoveFacts
) => {
  const { busy } = facts.tabs;

  if (busy.length > 0) {
    throw new CliError(
      "busy_tabs",
      `Busy blocks: ${busy.map((entry) => entry.described).join(", ")}. Pass --close-busy-tabs to close them after the user agrees`,
      { blocks: busy.map((entry) => entry.reported) }
    );
  }

  const lost = facts.work && lostWork(facts.target, "removing", facts.work);

  if (lost) {
    throw lost;
  }

  if (args["dry-run"] && !args.force && facts.locked !== null) {
    const reason = facts.locked.trim();
    const why = reason === "" ? "" : `: ${reason}`;

    throw new CliError(
      "git_failed",
      `${facts.target} is locked${why}. git worktree remove refuses a locked worktree without --force`
    );
  }

  const warnings = [...facts.tabs.warnings];
  const branch = branchStep(config, facts, warnings);

  const result: Planned = {
    branch: facts.branch,
    removed: facts.target,
    repo: facts.located.root,
    warnings,
  };

  const { check, sweep, ...steps } = stepsOf(facts);

  const planned: RemovePlan = {
    branch,
    check,
    sweep,
    plan: { ...steps, result },
  };

  return planned;
};
