import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { gatherRemove } from "@/commands/remove/facts.ts";
import type { RemoveFacts } from "@/commands/remove/facts.ts";
import {
  deleteAt,
  keep,
  planRemove,
  removeStep,
  sweepStep,
} from "@/commands/remove/plan.ts";
import type {
  BranchKept,
  BranchStep,
  RemovePlan,
  RemoveResult,
} from "@/commands/remove/plan.ts";
import { closeTabs } from "@/commands/remove/tabs.ts";
import { loadConfig, rebuildableSegments } from "@/config/config.ts";
import { runPlan } from "@/core/plan.ts";
import type { BackgroundStep, Step } from "@/core/plan.ts";
import { CliError, warnOnCliError } from "@/core/proc/proc.ts";
import { commitIfAny, fetchOrigin, gitAt, isAncestor } from "@/git/git.ts";
import { defaultBranch, listPullRequests } from "@/github/github.ts";
import { lostWork, readWork } from "@/worktree/work-to-lose.ts";

const parse = (args: string[]) => {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "close-busy-tabs": { default: false, type: "boolean" },
      "dry-run": { default: false, type: "boolean" },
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

const forceRemove = async (root: string, target: string) => {
  await gitAt(root).run(["worktree", "remove", "--force", "--force", target]);

  if (existsSync(target)) {
    rmSync(target, { recursive: true });
    await gitAt(root).run(["worktree", "prune"]);
  }
};

interface Settled {
  step: Exclude<BranchStep, { kind: "ask-remote" }>;
  lead: string[];
  warnings: string[];
}

const settle = async (
  facts: RemoveFacts,
  { at, test: commit }: Extract<BranchStep, { kind: "ask-remote" }>
) => {
  const { branch, fetch, located, origin } = facts;
  const site = located.kind === "linked" ? located.root : facts.target;

  const [fetchWarning, pulls] = await Promise.all([
    fetch.done ? null : fetchOrigin(site, false),
    origin.github &&
      listPullRequests(
        origin.github,
        [`--head=${branch}`, "--state", "merged"],
        ["headRefOid"]
      ),
  ]);

  const warnings = [fetchWarning ?? []].flat();
  const refsMoved = !fetch.done && fetchWarning === null;

  const byRef = await warnOnCliError(
    warnings,
    "merge check failed",
    null,
    async () =>
      (refsMoved || facts.base === null) &&
      (await isAncestor(
        site,
        commit,
        `origin/${await defaultBranch(located.root, origin.github)}`
      ))
  );

  const asked = byRef === false && pulls !== null;

  if (asked && pulls.error !== null) {
    warnings.push(`merged PR check failed: ${pulls.error}`);
  }

  const held = asked
    ? await Promise.all(
        pulls.prs.map(
          async (pr) => await isAncestor(site, commit, pr.headRefOid)
        )
      )
    : [byRef === true];

  return held.includes(true)
    ? ({ lead: [], step: deleteAt(at), warnings } satisfies Settled)
    : ({
        lead: [`kept local branch ${facts.branch}: not merged`],
        step: keep("not_merged"),
        warnings,
      } satisfies Settled);
};

const applyBranch = async (
  { branch, located }: RemoveFacts,
  step: Settled["step"],
  tipRead: string | Promise<string | null> | null,
  warnings: string[]
) => {
  if (step.kind === "keep") {
    return step.kept;
  }

  const moved = (await tipRead) !== step.at;

  const deletion = moved
    ? null
    : await gitAt(located.root).run(["branch", "-D", "--", String(branch)]);

  if (deletion?.status === 0) {
    return null;
  }

  const reason = deletion?.stderr.trim() ?? "it moved during the teardown";
  warnings.unshift(`branch ${branch} not deleted: ${reason}`);

  const kept: BranchKept = "not_deleted";

  return kept;
};

const headOf = async (entry: string, headFile: string) => {
  const text = readFileSync(headFile, "utf-8").trim();

  return text.startsWith("ref: ") ? await commitIfAny(entry, "HEAD") : text;
};

const planOf = (steps: Step[], background: BackgroundStep[] = []) => ({
  background,
  steps,
  fallback: null,
  result: null,
});

const failureOf = async (step: Step) => {
  try {
    await runPlan(planOf([step]));

    return null;
  } catch (error) {
    // SAFETY: a failed step of a plan throws its `CliError`.
    return (error as CliError).message;
  }
};

interface Checked {
  adopted: string | null;
  sweep: BackgroundStep[];
}

const confirmClean = async (
  { located, target }: RemoveFacts,
  {
    advance,
    back,
    entry,
    headFile,
    lock,
    restore,
    tip,
  }: NonNullable<RemovePlan["check"]>,
  rebuildable: readonly string[]
) => {
  const work = await readWork(
    entry,
    located.kind,
    located.root,
    rebuildable,
    "top"
  );

  const head = await headOf(entry, headFile);
  const moved = tip !== null && head !== tip;
  const lost = lostWork(target, "removing", work);

  if (!lost && !moved) {
    const clean: Checked = {
      adopted: null,
      sweep: [sweepStep(entry, work.untrackedDots)],
    };

    return clean;
  }

  await runPlan(planOf(moved ? advance : []));
  await runPlan(planOf([lock]));

  const stuck = lstatSync(target, { throwIfNoEntry: false })
    ? "the path exists"
    : await failureOf(back);

  if (stuck !== null) {
    throw new CliError(
      "git_failed",
      `cannot move ${entry} back to ${target}: ${stuck}. The worktree stays at ${entry}, locked`
    );
  }

  await runPlan(planOf(restore));

  if (lost) {
    throw lost;
  }

  await runPlan(planOf([removeStep(located.root, target, work.untrackedDots)]));

  const adopting: Checked = { adopted: head, sweep: [] };

  return adopting;
};

const tearDown = async (
  facts: RemoveFacts,
  { branch, check, plan, sweep }: RemovePlan,
  force: boolean,
  rebuildable: readonly string[]
) => {
  const { warnings } = plan.result;
  const { located } = facts;

  const settling =
    branch.kind === "ask-remote"
      ? settle(facts, branch)
      : ({ lead: [], step: branch, warnings: [] } satisfies Settled);

  const record = ({ lead, step, warnings: asked }: Settled) => {
    warnings.unshift(...lead);
    warnings.push(...asked);

    return step;
  };

  const early = located.kind === "checkout" ? record(await settling) : null;

  const removeIt = async () => {
    if (located.kind === "linked" && force) {
      await forceRemove(located.root, facts.target);

      return null;
    }

    if (check) {
      mkdirSync(path.dirname(check.entry), { recursive: true });
    }

    const { used } = await runPlan(plan);

    return used === "steps" ? check : null;
  };

  const removeAndClose = async () => {
    const checking = await removeIt();

    const tipRead =
      branch.kind === "keep"
        ? null
        : commitIfAny(located.root, `refs/heads/${facts.branch}`);

    const checked = checking
      ? await confirmClean(facts, checking, rebuildable)
      : ({ adopted: null, sweep: [] } satisfies Checked);

    await runPlan(planOf([], [...sweep, ...checked.sweep]));

    return {
      closedBlocks: await closeTabs(facts.tabs, warnings),
      tipRead: checked.adopted ?? tipRead,
    };
  };

  const [{ closedBlocks, tipRead }, late] = await Promise.all([
    removeAndClose(),
    settling,
  ]);

  const branchKept = await applyBranch(
    facts,
    early ?? record(late),
    tipRead,
    warnings
  );

  const { branch: name, removed, repo } = plan.result;

  const result: RemoveResult = {
    branch: name,
    branchDeleted: name !== null && branchKept === null,
    branchKept,
    closedBlocks,
    removed,
    repo,
    warnings,
  };

  return result;
};

/**
 * `remove <path> [--force] [--close-busy-tabs] [--keep-tab] [--dry-run]`: removes a managed worktree, closes the Tern blocks in
 * it, and applies the teardown policy to the branch. It reads the facts ({@link gatherRemove}), makes the plan
 * ({@link planRemove}), and runs it. `--dry-run` runs every refusal check without a write or network access, and returns the
 * result with `branchDeleted: false`, `branchKept: null`, no closed block and `dryRun: true`.
 *
 * A linked worktree moves to the trash folder of the worktree root, where a background `git worktree remove` deletes it, or
 * `git worktree remove` runs at once (see {@link planRemove}). git refuses to remove a worktree that contains untracked files.
 * Both commands therefore pass one `--force` when the last read of the work found an untracked dot file that does not count.
 * With `--force`, `remove` runs `git worktree remove --force --force` on a linked worktree. If the folder still exists after
 * that, `remove` deletes it and prunes its record.
 *
 * After the move to the trash folder, `remove` reads the work to lose of the moved folder again. Nothing starts in the
 * background before that check passes:
 *
 * - If work was written after the first read, `remove` moves the folder back with `HEAD` on its branch and refuses with
 *   `dirty_worktree`, as the first read does.
 * - If only a commit was made on the detached `HEAD` before the move, `remove` moves the branch to that commit and moves the
 *   folder back. `git worktree remove` then removes the folder. A branch that would otherwise be deleted is kept as
 *   `not_deleted`, like any branch that moved during the teardown.
 * - If a file or folder is at the path of the worktree again, or the move back fails, the moved folder stays locked in the
 *   trash folder, and `remove` fails with `git_failed` and its path.
 *
 * For a checkout, `remove` asks the network about the branch before `ovnfs rm --force <name>`, because the merge check reads
 * the checkout, and closes the tabs after the removal. For a linked worktree, it asks the network while it removes the
 * worktree and closes the tabs. For both, it deletes the branch last, and only if the branch still points at the commit that
 * `remove` read before the teardown.
 *
 * The network merge check fetches `origin` without `--prune` in the folder where it tests the tip, unless a checkout already
 * fetched it for its own commits. At the same time, it lists the merged pull requests of the branch with gh. The tip is merged
 * when `origin/<default branch>` or the head of a merged pull request contains it. A failed fetch or ref check adds a warning.
 * A failed pull request list adds one only when the ref check ran and did not find the tip merged. A branch that is not merged
 * is kept as `not_merged`, and the warning `kept local branch <branch>: not merged` comes first.
 */
export const run = async (args: string[]) => {
  const options = parse(args);
  const config = loadConfig();
  const facts = await gatherRemove(options, config);
  const planned = planRemove(options, config, facts);

  if (options["dry-run"]) {
    const planResult = planned.plan.result;

    const result: RemoveResult = {
      branch: planResult.branch,
      branchDeleted: false,
      branchKept: null,
      closedBlocks: [],
      removed: planResult.removed,
      repo: planResult.repo,
      warnings: facts.tabs.warnings,
    };

    return { ...result, dryRun: true };
  }

  return await tearDown(
    facts,
    planned,
    options.force,
    rebuildableSegments(config, facts.origin.github)
  );
};
