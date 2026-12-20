import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { gatherRemove } from "@/commands/remove/facts.ts";
import type { RemoveFacts } from "@/commands/remove/facts.ts";
import { planRemove } from "@/commands/remove/plan.ts";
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
import type { GhPullRequest } from "@/github/github.ts";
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
  const removal = await gitAt(root).run([
    "worktree",
    "remove",
    "--force",
    "--force",
    target,
  ]);

  if (removal.status !== 0 || existsSync(target)) {
    rmSync(target, { force: true, recursive: true });
    await gitAt(root).run(["worktree", "prune"]);
  }
};

interface Asked {
  merged: boolean;
  warnings: string[];
}

const inPullRequest = async (
  pulls: { error: string | null; prs: Pick<GhPullRequest, "headRefOid">[] },
  site: string,
  commit: string,
  asked: Asked
) => {
  if (pulls.error !== null) {
    asked.warnings.push(`merged PR check failed: ${pulls.error}`);
  }

  const held = await Promise.all(
    pulls.prs.map(async (pr) => await isAncestor(site, commit, pr.headRefOid))
  );

  return held.includes(true);
};

const mergedRemotely = async (
  facts: RemoveFacts,
  site: string,
  commit: string
) => {
  const { branch, fetch, located, origin } = facts;
  const asked: Asked = { merged: false, warnings: [] };

  const [fetchWarning, pulls] = await Promise.all([
    fetch.done ? null : fetchOrigin(site, false),
    origin.github &&
      listPullRequests(
        origin.github,
        [`--head=${branch}`, "--state", "merged"],
        ["headRefOid"]
      ),
  ]);

  asked.warnings.push(...[fetchWarning ?? []].flat());
  const refsMoved = !fetch.done && fetchWarning === null;

  const byRef = await warnOnCliError(
    asked.warnings,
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

  asked.merged =
    byRef === true ||
    (byRef === false &&
      pulls !== null &&
      (await inPullRequest(pulls, site, commit, asked)));

  return asked;
};

const mergeCheck = async (facts: RemoveFacts, commit: string) => {
  const { base, located } = facts;
  const site = located.kind === "linked" ? located.root : facts.target;

  if (
    facts.merged === null &&
    base !== null &&
    (await isAncestor(site, commit, `origin/${base}`))
  ) {
    const asked: Asked = { merged: true, warnings: [] };

    return asked;
  }

  return await mergedRemotely(facts, site, commit);
};

interface Settled {
  step: Exclude<BranchStep, { kind: "ask-remote" }>;
  lead: string[];
  warnings: string[];
}

const settle = async (
  facts: RemoveFacts,
  { at, test }: Extract<BranchStep, { kind: "ask-remote" }>
) => {
  const { merged, warnings } = await mergeCheck(facts, test);

  return merged
    ? ({ lead: [], step: { at, kind: "delete" }, warnings } satisfies Settled)
    : ({
        lead: [`kept local branch ${facts.branch}: not merged`],
        step: { kept: "not_merged", kind: "keep" },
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

  const moved =
    (await (tipRead ?? commitIfAny(located.root, `refs/heads/${branch}`))) !==
    step.at;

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

const planOf = (steps: Step[], background: BackgroundStep[] = []) => ({
  background,
  steps,
  fallback: null,
  result: null,
});

const confirmClean = async (
  { located, target }: RemoveFacts,
  {
    adopt,
    back,
    entry,
    headFile,
    refuse,
    tip,
  }: NonNullable<RemovePlan["check"]>,
  rebuildable: readonly string[]
) => {
  const work = await readWork(
    entry,
    { removing: "linked" },
    located.root,
    rebuildable,
    false
  );

  const head = readFileSync(headFile, "utf-8").trim();
  const moved = tip !== null && head !== tip;
  const lost = lostWork(target, "removing", work);

  if (!lost && !moved) {
    return null;
  }

  await runPlan(planOf(moved ? adopt : back));

  if (lost && work.changes.length === 0) {
    throw lost;
  }

  await runPlan(planOf(refuse));

  return head;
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

  const removeAndClose = async () => {
    if (located.kind === "linked" && force) {
      await forceRemove(located.root, facts.target);

      return {
        closedBlocks: await closeTabs(facts.tabs, warnings),
        tipRead: null,
      };
    }

    if (check) {
      mkdirSync(path.dirname(check.entry), { recursive: true });
    }

    const { used } = await runPlan(plan);

    const tipRead =
      branch.kind === "delete"
        ? commitIfAny(located.root, `refs/heads/${facts.branch}`)
        : null;

    const adopted =
      check && used === "steps"
        ? await confirmClean(facts, check, rebuildable)
        : null;

    await runPlan(planOf([], sweep));

    return {
      closedBlocks: await closeTabs(facts.tabs, warnings),
      tipRead: adopted ?? tipRead,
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

  const result: RemoveResult = {
    ...plan.result,
    branchDeleted: facts.branch !== null && branchKept === null,
    branchKept,
    closedBlocks,
  };

  return result;
};

/**
 * `remove <path> [--force] [--close-busy-tabs] [--keep-tab] [--dry-run]`: removes a managed worktree and closes the Tern blocks in it, then
 * applies the teardown policy to the branch. It reads the facts ({@link gatherRemove}), makes the plan ({@link planRemove}), and runs it.
 * `--dry-run` runs each refusal check with no write and no network, and gives the result with `branchDeleted: false`, `branchKept: null`,
 * no closed block and `dryRun: true`.
 *
 * A linked worktree moves to the trash folder of the worktree root, and a background `git worktree remove` deletes it, or
 * `git worktree remove` runs at once (see {@link planRemove}). After the move, `remove` reads the work to lose of the moved folder again:
 * work written after the first read moves the folder back with its branch on `HEAD`, and gives the refusal of `git worktree remove` for
 * changes, or `dirty_worktree` for a hard-to-rebuild ignored file. A commit made on the detached `HEAD` before the move also moves the
 * folder back: the branch moves to it, `git worktree remove` removes the folder, and the branch stays as `not_deleted`, as for a branch
 * that moved during the teardown. Nothing starts in the background before that check passes. `--force` runs `git worktree remove --force --force`, and deletes the folder and prunes its
 * record when git fails or keeps it. A checkout asks the network about its branch before `ovnfs rm --force <name>`, because the merge check
 * reads the checkout. Then `remove` closes the tabs, asks the network about the branch of a linked worktree, and deletes the branch when it
 * still points at the tip that the check tested.
 *
 * The merge check of the network fetches `origin` without `--prune` where it tests the tip (unless a checkout fetched it for its own commits),
 * and lists the merged pull requests of the branch with gh at the same time. The tip is merged when `origin/<default branch>` holds it, or
 * when the head of a merged pull request holds it. Each failure adds a warning, and a branch that is not merged gives `not_merged` and
 * the warning `kept local branch <branch>: not merged` first.
 */
export const run = async (args: string[]) => {
  const options = parse(args);
  const config = loadConfig();
  const facts = await gatherRemove(options, config);
  const planned = planRemove(options, config, facts);

  if (options["dry-run"]) {
    return {
      ...planned.plan.result,
      branchDeleted: false,
      branchKept: null,
      dryRun: true,
      warnings: facts.tabs.warnings,
    };
  }

  return await tearDown(
    facts,
    planned,
    options.force,
    rebuildableSegments(config, facts.origin.github)
  );
};
