import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { gatherCreate } from "@/commands/create/facts.ts";
import type { CreateFacts, Source } from "@/commands/create/facts.ts";
import {
  addArgs,
  branchStep,
  gitStep,
  placedOn,
  planCheckout,
  planCreate,
  pullRequestBase,
  startCommit,
} from "@/commands/create/plan.ts";
import type {
  AddSpec,
  CreatePlan,
  CreateResult,
} from "@/commands/create/plan.ts";
import { setupLine, tryOpenTab, typeSetup } from "@/commands/create/tab.ts";
import { loadConfig, rebuildableSegments } from "@/config/config.ts";
import type { Config } from "@/config/config.ts";
import { makeTernWtHome } from "@/config/paths/paths.ts";
import { runPlan } from "@/core/plan.ts";
import type { Step } from "@/core/plan.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import { commitOf } from "@/git/git.ts";
import { updateSubmodules } from "@/git/submodules/submodules.ts";
import { recordPullRequestBase } from "@/github/github.ts";
import { issueStart, recordIssue } from "@/github/issue.ts";
import { ompWorktreeAdd } from "@/omp/omp.ts";
import {
  finishLeft,
  holdCheckout,
  openCheckoutThen,
  processStart,
} from "@/ovnfs/checkout-place.ts";
import {
  checkoutBackend,
  knownCheckouts,
  listCheckouts,
  managedHeads,
} from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";
import { relocate } from "@/worktree/relocate.ts";

interface Options {
  branch?: string;
  issue?: string;
  new: boolean;
  "no-tab": boolean;
  pr?: string;
  relocate: boolean;
  repo?: string;
  suggest: boolean;
}

const parse = (args: string[]) =>
  parseArgs({
    args,
    options: {
      branch: { type: "string" },
      issue: { type: "string" },
      new: { default: false, type: "boolean" },
      "no-tab": { default: false, type: "boolean" },
      pr: { type: "string" },
      relocate: { default: false, type: "boolean" },
      repo: { type: "string" },
      suggest: { default: false, type: "boolean" },
    },
  }).values;

const checkOptions = (options: Options) => {
  const { branch, pr, repo } = options;

  if (repo === undefined) {
    throw badArgs("--repo is required");
  }

  if (pr === undefined) {
    if (branch === undefined) {
      throw badArgs("pass one of --branch, --pr or --issue");
    }

    return { repo, source: { branch, isNew: options.new } };
  }

  if (branch !== undefined) {
    throw badArgs("pass one of --branch, --pr or --issue");
  }

  if (options.new) {
    throw badArgs("--new does not apply to --pr");
  }

  if (!/^[1-9]\d*$/u.test(pr)) {
    throw badArgs(`bad pull request number ${pr}`);
  }

  return { repo, source: { pr } };
};

const only = (steps: Step[]) => ({
  steps,
  background: [],
  fallback: null,
  result: null,
});

const addWithOmp = async (
  omp: string,
  facts: CreateFacts,
  spec: AddSpec,
  warnings: string[]
) => {
  const { root, target } = facts;

  if (spec.newBranch === null) {
    const args = [...addArgs(spec), target.path, spec.start];
    warnings.push(...(await ompWorktreeAdd(omp, root, args)));
  } else {
    const track = spec.track ? ["--track"] : [];
    await runPlan(
      only([gitStep(root, ["branch", ...track, spec.newBranch, spec.start])])
    );

    try {
      warnings.push(
        ...(await ompWorktreeAdd(omp, root, [target.path, spec.newBranch]))
      );
    } catch (error) {
      await runPlan(only([gitStep(root, ["branch", "-D", spec.newBranch])]));
      throw error;
    }
  }

  if (target.forkPr === null) {
    return;
  }

  try {
    await runPlan(only([branchStep(target, spec, target.path)]));
  } catch (error) {
    const remove = ["worktree", "remove", "--force", target.path];
    await runPlan(only([gitStep(root, remove)]));
    throw error;
  }
};

const placeCheckout = async (
  facts: CreateFacts,
  created: Extract<CreatePlan, { via: "checkout" }>,
  warnings: string[],
  lockStart: Promise<string | null>
) => {
  const { root, target } = facts;

  const relist = async () => {
    const checkouts = await listCheckouts(created.bin);
    const managed = await managedHeads(checkouts, root);

    return planCheckout(
      { ...facts, checkouts, managed },
      created.bin,
      created.prune
    );
  };

  const settle = async (
    name: string,
    plan: Extract<CreatePlan, { via: "checkout" | "reuse" }>
  ) => {
    if (plan.via === "reuse") {
      return plan.placed;
    }

    const { left, spec } = plan;

    const step = async (dir: string) => {
      await runPlan(only([branchStep(target, spec, dir)]));
    };

    const finish = async (dir: string) => {
      const place = {
        branch: target.branch,
        isNew: target.isNew,
        ownFetch: target.forkPr !== null,
        start: spec.start,
      };

      warnings.push(...(await finishLeft(root, dir, place, step)));

      return dir;
    };

    const open = async () => {
      const commit =
        startCommit(facts, spec.start) ?? (await commitOf(root, spec.start));

      return await openCheckoutThen(created.bin, root, name, commit, step);
    };

    const dir = left === null ? await open() : await finish(left);

    return placedOn(target.branch, "checkout", "tern", dir, "created");
  };

  return await holdCheckout(
    created.name,
    async (name) => {
      if (created.left !== null) {
        return await settle(name, await relist());
      }

      try {
        return await settle(name, created);
      } catch (error) {
        if (!(
          error instanceof CliError && error.message.startsWith("exists: ")
        )) {
          throw error;
        }

        return await settle(name, await relist());
      }
    },
    lockStart
  );
};

const placeNew = async (
  facts: CreateFacts,
  created: Exclude<CreatePlan, { via: "reuse" | "relocate" }>,
  warnings: string[],
  lockStart: Promise<string | null>
) => {
  await runPlan(only(created.prune));

  if (created.via === "checkout") {
    return await placeCheckout(facts, created, warnings, lockStart);
  }

  makeTernWtHome(facts.target.path);

  if (created.via === "omp") {
    await addWithOmp(created.omp, facts, created.spec, warnings);

    return created.placed;
  }

  mkdirSync(path.dirname(facts.target.path), { recursive: true });
  const { result } = await runPlan(created.plan);

  return result;
};

const place = async (
  facts: CreateFacts,
  created: CreatePlan,
  config: Config,
  warnings: string[],
  lockStart: Promise<string | null>
) => {
  if (created.via === "reuse") {
    await runPlan(only(created.prune));

    return created.placed;
  }

  if (created.via === "relocate") {
    const site = {
      rebuildable: rebuildableSegments(config, facts.origin.github),
      root: facts.root,
    };

    const relocated = await relocate(
      site,
      facts.target,
      created.existing,
      async () => {
        await runPlan(created.again());
      }
    );

    warnings.push(...relocated.warnings);

    return { ...created.placed, carried: relocated.carried };
  }

  const placed = await placeNew(facts, created, warnings, lockStart);
  warnings.push(...(await updateSubmodules(facts.root, placed.path)));

  return placed;
};

/**
 * `create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]`,
 * or `create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]`:
 * creates or reuses the managed worktree of a branch, an issue or a pull request, and opens or focuses its Tern tab.
 * `--suggest` returns the suggested issue branch and changes nothing. The command reads the facts ({@link gatherCreate}),
 * makes the plan ({@link planCreate}), and then creates the worktree.
 *
 * @param args - The command line arguments of `create`.
 * @returns The result of `create`, or the suggested issue branch for `--suggest`.
 */
export const run = async (args: string[]) => {
  const options = parse(args);
  const config = loadConfig();

  const lockStart =
    checkoutBackend(config) === null ? Promise.resolve(null) : processStart();

  let listing: Promise<OvnfsCheckout[]> | undefined;

  const loadCheckouts = async () => {
    listing ??= knownCheckouts(config);

    return await listing;
  };

  const start = await issueStart(options, config, loadCheckouts);

  if (start !== null && "suggestion" in start) {
    return start.suggestion;
  }

  const { repo, source }: { repo: string; source: Source } =
    start?.checked ?? checkOptions(options);

  const facts = await gatherCreate({ repo, source }, config, loadCheckouts);
  const created = planCreate({ relocate: options.relocate }, config, facts);
  const warnings = [...(start?.warnings ?? []), ...facts.warnings];
  const placed = await place(facts, created, config, warnings, lockStart);

  const issued =
    "issue" in source
      ? await recordIssue(source, placed.path, placed.branch)
      : {};

  const base = pullRequestBase(facts);

  if (base !== null) {
    warnings.push(
      ...(await recordPullRequestBase(placed.path, placed.branch, base))
    );
  }

  const shown = { ...facts, config, warnings };
  const tab = options["no-tab"] ? null : await tryOpenTab(shown, placed);
  const line = setupLine(shown, placed.status);

  const setup =
    line === null ? null : { line, typed: await typeSetup(shown, line, tab) };

  return {
    ...placed,
    ...issued,
    repo: facts.root,
    setup,
    tab,
    warnings,
  } satisfies CreateResult;
};
