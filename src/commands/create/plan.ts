import path from "node:path";

import type { CreateFacts, Target } from "@/commands/create/facts.ts";
import type { Config } from "@/config/config.ts";
import { pathConflict } from "@/config/paths/paths.ts";
import type { WorktreeKind, WorktreeOwner } from "@/config/paths/paths.ts";
import type { BackgroundStep, Plan, Step } from "@/core/plan.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";
import type { CreatedIssue } from "@/github/issue.ts";
import { checkoutName } from "@/ovnfs/ovnfs.ts";

/** The maximum age in milliseconds at which `create --branch` uses the remote-tracking refs of the last fetch and does not fetch again. */
export const FETCH_FRESH_MS = 120_000;

const USER_PART =
  /^(?:(?<scheme>[a-z\d+.-]*:\/\/)[^/@]*@|[^/:@]*@(?=[^/]*:))/iu;

/**
 * Tells if `FETCH_HEAD` holds a fetch of the origin `url` of the last {@link FETCH_FRESH_MS}: it changed in that time and has a line of the
 * URL as git writes it (`transport_anonymize_url`): with no user part, which is the part until the first `@` before the first `/` after the
 * scheme, or the `user@` of an scp-like `user@host:path` (the `@` of a local path stays), and with no trailing `/` and no `.git`. An empty
 * `FETCH_HEAD` is a fetch that failed or runs.
 *
 * @param fetchHead - The age of `FETCH_HEAD` and a reader of its text, or null when it is missing.
 * @param url - The URL of `origin`.
 * @returns True when `create --branch` can skip the fetch.
 */
export const fetchedLately = (
  fetchHead: { ageMs: number; read: () => string } | null,
  url: string
) => {
  if (fetchHead === null || fetchHead.ageMs > FETCH_FRESH_MS) {
    return false;
  }

  const anonymous = url.replace(USER_PART, "$<scheme>");
  let end = anonymous.length;

  while (anonymous.endsWith("/", end)) {
    end -= 1;
  }

  const bare = anonymous.slice(0, end);
  const named = ` of ${bare.endsWith(".git") ? bare.slice(0, -4) : bare}`;

  return fetchHead
    .read()
    .split("\n")
    .some((line) => line.endsWith(named));
};

/** How `create` got the worktree. */
export type CreateStatus = "created" | "relocated" | "reused";

/** Who owns the worktree that `create` gives: `tern` or `omp` as `worktreeOwner` says, or `main` for the main checkout. */
export type Owner = Exclude<WorktreeOwner, null> | "main";

/** The Tern tab that shows the worktree. */
export interface CreatedTab {
  block: number;
  opened: boolean;
  session: string;
}

/** The worktree that `create` gives. `carried` lists the hard-to-rebuild files that a rebuilt relocation copied into it, and is empty otherwise. */
export interface Placed {
  branch: string;
  carried: string[];
  kind: WorktreeKind | null;
  owner: Owner;
  path: string;
  status: CreateStatus;
}

/**
 * The output of `create`. `issue` is set for `--issue` with an issue reference. `setup` holds the setup commands of a new worktree as one
 * `line`, and `typed` is true when `create` typed the line into the tab that it opened. `setup` is null for a reused or relocated worktree,
 * and for a repository without setup commands.
 */
export interface CreateResult extends Placed {
  issue?: CreatedIssue;
  repo: string;
  setup: { line: string; typed: boolean } | null;
  tab: CreatedTab | null;
  warnings: string[];
}

/** How to add a worktree: at `start`, detached or on `newBranch` when it is set, with `origin/<newBranch>` as upstream when `track` is true. */
export interface AddSpec {
  detach: boolean;
  newBranch: string | null;
  start: string;
  track: boolean;
}

/**
 * What `create` does. `reuse` gives `placed`. `git` runs `plan`. `omp` adds the worktree with `omp worktree add` in clone mode. `checkout`
 * opens the ovnfs checkout `name`, or finishes the checkout at `left` that an earlier `create` left. `relocate` moves `existing` to the
 * target, and makes and runs the plan of `again` only when it makes the worktree again, so a move needs no start ref. `prune` first removes
 * the record of a worktree that has no folder.
 */
export type CreatePlan =
  | { via: "reuse"; placed: Placed; prune: Step[] }
  | { via: "git"; prune: Step[]; plan: Plan<Placed> }
  | { via: "omp"; omp: string; prune: Step[]; placed: Placed; spec: AddSpec }
  | {
      via: "checkout";
      bin: string;
      prune: Step[];
      name: string;
      left: string | null;
      spec: AddSpec;
    }
  | {
      via: "relocate";
      existing: Worktree;
      again: () => Plan<Placed>;
      placed: Placed;
    };

/** The worktree of the branch `name` at `dir`, of the type `type` and the owner `who`, which `create` got as `how`, with nothing carried. */
export const placedOn = (
  name: string,
  type: WorktreeKind | null,
  who: Owner,
  dir: string,
  how: CreateStatus
) =>
  ({
    branch: name,
    carried: [],
    kind: type,
    owner: who,
    path: dir,
    status: how,
  }) satisfies Placed;

/** A git step in the folder `dir` whose failure is `git_failed`. */
export const gitStep = (dir: string, args: string[]) =>
  ({
    args: ["-C", dir, ...args],
    code: "git_failed",
    tool: "git",
  }) satisfies Step;

/** The flags of `git worktree add` and `omp worktree add` for `spec`, without `--track`. */
export const addArgs = (spec: AddSpec) => [
  ...(spec.detach ? ["--detach"] : []),
  ...(spec.newBranch === null ? [] : ["-b", spec.newBranch]),
];

/** The commit of the ref `start` in the facts: a ref of `origin` that `create` read, or the branch of a worktree that git lists. Else undefined. */
export const startCommit = (facts: CreateFacts, start: string) =>
  facts.refCommits.get(start) ??
  facts.worktrees.find((worktree) => worktree.branch === start)?.head;

/** The step that puts the new worktree at `dir` on the branch of `target`: `gh pr checkout` for a fork pull request, else `git switch`. */
export const branchStep = (target: Target, spec: AddSpec, dir: string) => {
  if (target.forkPr !== null) {
    return {
      args: ["pr", "checkout", target.forkPr, "--branch", target.branch],
      code: "gh_failed",
      cwd: dir,
      tool: "gh",
    } satisfies Step;
  }

  const branchFlags =
    spec.newBranch === null
      ? []
      : [...(spec.track ? ["--track"] : []), "-c", spec.newBranch];

  return gitStep(dir, ["switch", ...branchFlags, spec.start]);
};

const defaultName = (facts: CreateFacts) => {
  const name = facts.defaultBranch;

  if (name instanceof CliError) {
    throw name;
  }

  return name;
};

const startPoint = (facts: CreateFacts) => {
  const name = defaultName(facts);

  return facts.origin.present ? `origin/${name}` : name;
};

/** The base branch of a pull request of the new branch: the default branch for a new branch of a repository with an `origin`, else null. */
export const pullRequestBase = (facts: CreateFacts) =>
  facts.target.isNew && facts.origin.present ? defaultName(facts) : null;

/**
 * The start point and the branch flags for a new worktree of the target. Throws when the branch is not local, not on `origin` and not new.
 *
 * @param facts - The facts of the run.
 * @returns How to add the worktree.
 */
export const addSpec = (facts: CreateFacts) => {
  const { branch, forkPr, isNew, pr } = facts.target;

  if (forkPr !== null || isNew) {
    return {
      detach: forkPr !== null,
      newBranch: forkPr === null ? branch : null,
      start: startPoint(facts),
      track: false,
    } satisfies AddSpec;
  }

  if (facts.local || facts.remote) {
    return {
      detach: false,
      newBranch: facts.local ? null : branch,
      start: facts.local ? branch : `origin/${branch}`,
      track: !facts.local,
    } satisfies AddSpec;
  }

  if (pr === null) {
    throw badArgs(`no branch ${branch}; pass --new to create it`);
  }

  if (facts.fetchWarning === null) {
    throw badArgs(
      `branch ${branch} of pull request ${pr} is not on origin; it may have been deleted`
    );
  }

  throw new CliError(
    "git_failed",
    `no branch ${branch} of pull request ${pr} locally or on origin; ${facts.fetchWarning}`
  );
};

const assertPlaceable = (facts: CreateFacts) => {
  const { commonDir, root, target } = facts;

  if (commonDir !== path.join(root, ".git")) {
    throw new CliError(
      "not_managed",
      `${root} keeps its git folder at ${commonDir}, so tern-wt could not find a linked worktree of it again`
    );
  }

  if (facts.targetTaken) {
    throw pathConflict(target.path, target.branch);
  }
};

const claimSteps = (
  facts: CreateFacts,
  pool: { head: string; path: string },
  spec: AddSpec
) => {
  const { root, target } = facts;

  const claim = {
    ...gitStep(root, ["worktree", "move", pool.path, target.path]),
    undo: gitStep(root, ["worktree", "remove", "--force", target.path]),
  };

  const { branch } = target;

  if (startCommit(facts, spec.start) !== pool.head) {
    return [claim, branchStep(target, spec, target.path)];
  }

  const track = spec.track ? ["--track"] : [];
  const ref = `refs/heads/${branch}`;

  return [
    claim,
    {
      ...gitStep(target.path, ["branch", ...track, branch, spec.start]),
      undo: gitStep(root, ["branch", "-D", branch]),
    },
    gitStep(target.path, ["diff-tree", "--quiet", "HEAD", ref]),
    gitStep(target.path, ["symbolic-ref", "HEAD", ref]),
  ];
};

const linkedPlan = (
  facts: CreateFacts,
  pool: CreateFacts["pool"],
  background: BackgroundStep[]
) => {
  const { root, target } = facts;
  const spec = addSpec(facts);
  const track = spec.track ? ["--track"] : [];
  const add = ["worktree", "add", ...track, ...addArgs(spec), "--"];
  const added = gitStep(root, [...add, target.path, spec.start]);
  const branch = branchStep(target, spec, target.path);

  const result = placedOn(
    target.branch,
    "linked",
    "tern",
    target.path,
    "created"
  );

  if (target.forkPr !== null) {
    const undo = gitStep(root, ["worktree", "remove", "--force", target.path]);

    return {
      background,
      result,
      fallback: null,
      steps: [{ ...added, undo }, branch],
    } satisfies Plan<Placed>;
  }

  if (pool === null) {
    return {
      background,
      result,
      fallback: null,
      steps: [added],
    } satisfies Plan<Placed>;
  }

  return {
    background,
    result,
    fallback: [added],
    steps: claimSteps(facts, pool, spec),
  } satisfies Plan<Placed>;
};

const reuseOmpPr = (facts: CreateFacts, prune: Step[]) => {
  const { ompPrBranch, branch } = facts.target;

  const found = facts.worktrees.find(
    (worktree) =>
      worktree.branch === ompPrBranch &&
      !worktree.prunable &&
      worktree.owner === "omp"
  );

  if (
    ompPrBranch === null ||
    !found ||
    (facts.ompPrHeadRef !== null && facts.ompPrHeadRef !== branch)
  ) {
    return null;
  }

  return {
    prune,
    placed: placedOn(ompPrBranch, "linked", "omp", found.path, "reused"),
    via: "reuse",
  } satisfies CreatePlan;
};

/**
 * Selects the checkout of `facts.target.branch`: the managed checkout on the branch to reuse, the detached checkout with the checkout name
 * that an earlier `create` left, or a new checkout. Throws `path_conflict` when a different checkout has the name. `create` runs it again in
 * the lock of the checkout with a new listing for a left checkout or when ovnfs gives `exists:`, so a second `create` of the branch reuses the checkout of the first.
 *
 * @param facts - The facts of the run, or the facts with the listing that `create` read in the lock.
 * @param bin - The path of the ovnfs binary.
 * @param prune - The steps that remove the records of worktrees with no folder.
 * @returns The plan of the checkout.
 */
export const planCheckout = (
  facts: CreateFacts,
  bin: string,
  prune: Step[]
) => {
  const { root, target } = facts;
  const name = checkoutName(root, target.branch);

  const onBranch = facts.managed.find(
    (entry) => entry.branch === target.branch
  );

  if (onBranch) {
    if (target.isNew) {
      throw badArgs(`branch ${target.branch} already exists`);
    }

    return {
      prune,
      placed: placedOn(
        target.branch,
        "checkout",
        "tern",
        onBranch.path,
        "reused"
      ),
      via: "reuse",
    } satisfies CreatePlan;
  }

  const taken = facts.checkouts.find((checkout) => checkout.name === name);

  const left = facts.managed.find(
    (entry) => entry.path === taken?.path && entry.branch === null
  );

  if (taken && !left) {
    throw pathConflict(taken.path, target.branch);
  }

  return {
    bin,
    name,
    prune,
    left: left?.path ?? null,
    spec: addSpec(facts),
    via: "checkout",
  } satisfies CreatePlan;
};

const placeNew = (config: Config, facts: CreateFacts, prune: Step[]) => {
  if (facts.ovnfs !== null) {
    return planCheckout(facts, facts.ovnfs, prune);
  }

  assertPlaceable(facts);

  const { root, target } = facts;

  if (facts.clone !== null) {
    return {
      prune,
      omp: facts.clone,
      placed: placedOn(target.branch, "linked", "tern", target.path, "created"),
      spec: addSpec(facts),
      via: "omp",
    } satisfies CreatePlan;
  }

  const pooled = config.pool && !facts.gitmodules;

  const background = pooled
    ? [
        {
          args: ["warm", "--repo", root],
          tool: "tern-wt",
        } satisfies BackgroundStep,
      ]
    : [];

  const plan = linkedPlan(facts, pooled ? facts.pool : null, background);

  return { plan, prune, via: "git" } satisfies CreatePlan;
};

/**
 * Selects what `create` does from the facts of the run, with no process and no file read. It reuses a worktree of the branch at the target
 * path, of omp or of the main checkout, reuses the omp checkout `pr-<n>` of a same-repository pull request when its `ompPrHeadRef` names the
 * head branch or is not set, adds a new worktree, or relocates a worktree from elsewhere when `relocate` is true. A new linked worktree
 * uses the pool worktree when the options file key `pool` is true and the repository has no `.gitmodules`. Plain `git worktree add` is its
 * fallback. Then `tern-wt warm` makes the next pool worktree in the background.
 *
 * @param args - `relocate`, true for `--relocate`.
 * @param config - The values of the options file.
 * @param facts - The facts of the run.
 * @returns What `create` does.
 */
export const planCreate = (
  args: { relocate: boolean },
  config: Config,
  facts: CreateFacts
) => {
  const { root, target } = facts;

  if (!facts.validName) {
    throw badArgs(`bad branch name ${target.branch}`);
  }

  if (target.isNew && (facts.local || facts.remote)) {
    throw badArgs(`branch ${target.branch} already exists`);
  }

  const existing = facts.worktrees.find(
    (worktree) => worktree.branch === target.branch
  );

  if (!existing || existing.prunable) {
    const prune = existing
      ? [gitStep(root, ["worktree", "remove", existing.path])]
      : [];

    return reuseOmpPr(facts, prune) ?? placeNew(config, facts, prune);
  }

  if (existing.atTarget || existing.owner === "omp") {
    const [owner, dir] = existing.atTarget
      ? (["tern", target.path] as const)
      : (["omp", existing.path] as const);

    return {
      placed: placedOn(target.branch, "linked", owner, dir, "reused"),
      prune: [],
      via: "reuse",
    } satisfies CreatePlan;
  }

  if (existing.main) {
    return {
      placed: placedOn(target.branch, null, "main", existing.path, "reused"),
      prune: [],
      via: "reuse",
    } satisfies CreatePlan;
  }

  if (!args.relocate) {
    throw new CliError(
      "worktree_exists_elsewhere",
      `${target.branch} has a worktree at ${existing.path}; pass --relocate to move it to ${target.path}`,
      { existing: existing.path, target: target.path }
    );
  }

  assertPlaceable(facts);

  return {
    existing,
    again: () => linkedPlan(facts, null, []),
    placed: placedOn(target.branch, "linked", "tern", target.path, "relocated"),
    via: "relocate",
  } satisfies CreatePlan;
};
