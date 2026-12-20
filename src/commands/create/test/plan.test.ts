import { describe, expect, it } from "vite-plus/test";

import type { CreateFacts, ListedWorktree } from "@/commands/create/facts.ts";
import { planCreate } from "@/commands/create/plan.ts";
import type { AddSpec, CreatePlan, Placed } from "@/commands/create/plan.ts";
import type { Config } from "@/config/config.ts";
import type { Step } from "@/core/plan.ts";
import { CliError } from "@/core/proc/proc.ts";

type Row = Omit<Partial<CreateFacts>, "target"> & {
  target?: Partial<CreateFacts["target"]>;
  relocate?: boolean;
  poolOn?: boolean;
};

const MAIN: ListedWorktree = {
  atTarget: false,
  branch: "main",
  head: "",
  locked: null,
  main: true,
  owner: null,
  path: "/r",
  prunable: false,
};

const BASE: CreateFacts = {
  checkouts: [],
  clone: null,
  commonDir: "/r/.git",
  defaultBranch: "main",
  fetchWarning: null,
  gitmodules: false,
  local: true,
  managed: [],
  ompPrHeadRef: null,
  origin: { github: null, present: true },
  ovnfs: null,
  pool: null,
  refCommits: new Map([
    ["origin/b", "c2"],
    ["origin/main", "c1"],
  ]),
  remote: false,
  root: "/r",
  target: {
    branch: "b",
    forkPr: null,
    isNew: false,
    ompPrBranch: null,
    path: "/w/r/b",
    pr: null,
  },
  targetTaken: false,
  validName: true,
  warnings: [],
  worktrees: [MAIN],
  wtRoot: { dir: "/w", omp: false },
};

const CONFIG = {
  checkout: "auto",
  cloneRoot: "/c",
  hotkeys: { new: [] },
  issueBranch: { fixLabels: [] },
  pool: true,
  rebuildable: {},
  setup: {},
  teardown: "worktree",
} satisfies Config;

const stepText = (step: Step) => {
  const at = step.cwd === undefined ? "" : `(${step.cwd}) `;

  return `${at}${step.tool} ${step.args.join(" ")}`;
};

const line = (step: Step) =>
  step.undo === undefined
    ? stepText(step)
    : `${stepText(step)} | undo ${stepText(step.undo)}`;

const placedLine = (placed: Placed) =>
  `${placed.status} ${placed.owner} ${placed.kind} ${placed.branch} ${placed.path} [${placed.carried.join(",")}]`;

const specLine = (spec: AddSpec) =>
  `spec ${spec.start} new=${spec.newBranch} detach=${spec.detach} track=${spec.track}`;

const summary = (plan: CreatePlan) => {
  if (plan.via === "reuse") {
    return [placedLine(plan.placed)];
  }

  if (plan.via === "relocate") {
    return [
      `relocate ${plan.existing.path}`,
      ...plan.again.steps.map((step) => `again ${line(step)}`),
      `again fallback ${plan.again.fallback?.map(line).join("; ") ?? "null"} background ${plan.again.background.length}`,
      placedLine(plan.placed),
    ];
  }

  const prune = plan.prune.map((step) => `prune ${line(step)}`);

  if (plan.via === "omp") {
    return [
      ...prune,
      `omp ${plan.omp}`,
      specLine(plan.spec),
      placedLine(plan.placed),
    ];
  }

  if (plan.via === "checkout") {
    return [
      ...prune,
      `checkout ${plan.bin} ${plan.name} left=${plan.left}`,
      specLine(plan.spec),
    ];
  }

  return [
    ...prune,
    ...plan.plan.steps.map((step) => `step ${line(step)}`),
    ...(plan.plan.fallback ?? []).map((step) => `fallback ${line(step)}`),
    ...plan.plan.background.map((step) => `background ${line(step)}`),
    placedLine(plan.plan.result),
  ];
};

const outcome = ({ relocate = false, poolOn = true, target, ...over }: Row) => {
  const facts = { ...BASE, ...over, target: { ...BASE.target, ...target } };

  try {
    return summary(
      planCreate({ relocate }, { ...CONFIG, pool: poolOn }, facts)
    );
  } catch (error) {
    return error;
  }
};

const worktree = (over: Partial<ListedWorktree>) => ({
  ...MAIN,
  branch: "b",
  main: false,
  path: "/x/b",
  ...over,
});

const ADD = "step git -C /r worktree add -- /w/r/b b";
const WARM = "background tern-wt warm --repo /r";
const CREATED = "created tern linked b /w/r/b []";
const NEW_START = "git -C /r worktree add -b b -- /w/r/b origin/main";
const POOL_DIR = "/w/.pool/r";
const POOL = { head: "c0", path: POOL_DIR };
const CLAIM = `step git -C /r worktree move ${POOL_DIR} /w/r/b | undo git -C /r worktree move /w/r/b ${POOL_DIR}`;
const UNDO_BRANCH = "undo git -C /r branch -D b";
const ON_B = "step git -C /w/r/b symbolic-ref HEAD refs/heads/b";
const elsewhere = worktree({ owner: "tern" });
const omp = worktree({ branch: "pr-7", owner: "omp", path: "/o/pr-7" });
const samePr = { ompPrBranch: "pr-7", pr: "7" };
const left = { branch: null, name: "r-b", path: "/m/r-b" };
const taken = { git: true, name: "r-b", path: "/m/r-b", source: "/r" };

const notOnOrigin =
  "branch b of pull request 7 is not on origin; it may have been deleted";

const ROWS: [string, Row, unknown][] = [
  [
    "a bad branch name",
    { validName: false },
    new CliError("bad_args", "bad branch name b"),
  ],
  [
    "--new on a local branch",
    { target: { isNew: true } },
    new CliError("bad_args", "branch b already exists"),
  ],
  [
    "--new on an origin branch",
    { local: false, remote: true, target: { isNew: true } },
    new CliError("bad_args", "branch b already exists"),
  ],
  ["a local branch", {}, [ADD, WARM, CREATED]],
  [
    "an origin branch",
    { local: false, remote: true },
    [
      "step git -C /r worktree add --track -b b -- /w/r/b origin/b",
      WARM,
      CREATED,
    ],
  ],
  [
    "a new branch from origin",
    { local: false, target: { isNew: true } },
    [`step ${NEW_START}`, WARM, CREATED],
  ],
  [
    "a new branch without origin",
    {
      local: false,
      origin: { github: null, present: false },
      target: { isNew: true },
    },
    ["step git -C /r worktree add -b b -- /w/r/b main", WARM, CREATED],
  ],
  [
    "a new branch when the default branch is unknown",
    {
      defaultBranch: new CliError("gh_failed", "no gh"),
      local: false,
      target: { isNew: true },
    },
    new CliError("gh_failed", "no gh"),
  ],
  [
    "a missing branch",
    { local: false },
    new CliError("bad_args", "no branch b; pass --new to create it"),
  ],
  [
    "a pull request branch not on origin",
    { local: false, target: { pr: "7" } },
    new CliError("bad_args", notOnOrigin),
  ],
  [
    "a pull request branch after a failed fetch",
    { fetchWarning: "fetch failed: x", local: false, target: { pr: "7" } },
    new CliError(
      "git_failed",
      "no branch b of pull request 7 locally or on origin; fetch failed: x"
    ),
  ],
  [
    "a fork pull request",
    {
      local: false,
      poolOn: false,
      target: { branch: "pr-7", forkPr: "7", path: "/w/r/pr-7", pr: "7" },
    },
    [
      "step git -C /r worktree add --detach -- /w/r/pr-7 origin/main | undo git -C /r worktree remove --force /w/r/pr-7",
      "step (/w/r/pr-7) gh pr checkout 7 --branch pr-7",
      "created tern linked pr-7 /w/r/pr-7 []",
    ],
  ],
  [
    "a fork pull request beside a pool",
    {
      pool: POOL,
      target: { branch: "pr-7", forkPr: "7", path: "/w/r/pr-7", pr: "7" },
    },
    [
      "step git -C /r worktree add --detach -- /w/r/pr-7 origin/main | undo git -C /r worktree remove --force /w/r/pr-7",
      "step (/w/r/pr-7) gh pr checkout 7 --branch pr-7",
      WARM,
      "created tern linked pr-7 /w/r/pr-7 []",
    ],
  ],
  [
    "a local branch with a pool",
    { pool: POOL },
    [
      CLAIM,
      "step git -C /w/r/b switch b",
      `fallback ${ADD.slice(5)}`,
      WARM,
      CREATED,
    ],
  ],
  [
    "an origin branch with a pool",
    { local: false, pool: POOL, remote: true },
    [
      CLAIM,
      "step git -C /w/r/b switch --track -c b origin/b",
      "fallback git -C /r worktree add --track -b b -- /w/r/b origin/b",
      WARM,
      CREATED,
    ],
  ],
  [
    "a new branch with a pool",
    { local: false, pool: POOL, target: { isNew: true } },
    [
      CLAIM,
      "step git -C /w/r/b switch -c b origin/main",
      `fallback ${NEW_START}`,
      WARM,
      CREATED,
    ],
  ],
  [
    "a new branch with a pool at its start commit",
    {
      local: false,
      pool: { head: "c1", path: POOL_DIR },
      target: { isNew: true },
    },
    [
      CLAIM,
      `step git -C /w/r/b branch b origin/main | ${UNDO_BRANCH}`,
      ON_B,
      `fallback ${NEW_START}`,
      WARM,
      CREATED,
    ],
  ],
  [
    "an origin branch with a pool at its start commit",
    { local: false, pool: { head: "c2", path: POOL_DIR }, remote: true },
    [
      CLAIM,
      `step git -C /w/r/b branch --track b origin/b | ${UNDO_BRANCH}`,
      ON_B,
      "fallback git -C /r worktree add --track -b b -- /w/r/b origin/b",
      WARM,
      CREATED,
    ],
  ],
  [
    "a new branch with a pool that is not detached",
    {
      local: false,
      pool: { head: "ref: refs/heads/main", path: POOL_DIR },
      target: { isNew: true },
    },
    [
      CLAIM,
      "step git -C /w/r/b switch -c b origin/main",
      `fallback ${NEW_START}`,
      WARM,
      CREATED,
    ],
  ],
  [
    "a local branch with a pool at its commit",
    { pool: { head: "c2", path: POOL_DIR } },
    [
      CLAIM,
      "step git -C /w/r/b switch b",
      `fallback ${ADD.slice(5)}`,
      WARM,
      CREATED,
    ],
  ],
  [
    "a pool with the key pool false",
    { pool: POOL, poolOn: false },
    [ADD, CREATED],
  ],
  [
    "a repository with submodules",
    { gitmodules: true, pool: POOL },
    [ADD, CREATED],
  ],
  [
    "a main checkout with its git folder elsewhere",
    { commonDir: "/g" },
    new CliError(
      "not_managed",
      "/r keeps its git folder at /g, so tern-wt could not find a linked worktree of it again"
    ),
  ],
  [
    "a path that is taken",
    { targetTaken: true },
    new CliError(
      "path_conflict",
      "/w/r/b exists and is not the worktree of b",
      { path: "/w/r/b" }
    ),
  ],
  [
    "omp clone mode",
    { clone: "/bin/omp", local: false, remote: true },
    ["omp /bin/omp", "spec origin/b new=b detach=false track=true", CREATED],
  ],
  [
    "a worktree at the target",
    { worktrees: [MAIN, worktree({ atTarget: true, path: "/link/b" })] },
    ["reused tern linked b /w/r/b []"],
  ],
  [
    "an omp worktree of the branch",
    { worktrees: [MAIN, worktree({ owner: "omp", path: "/o/b" })] },
    ["reused omp linked b /o/b []"],
  ],
  [
    "the branch of the main checkout",
    { target: { branch: "main", path: "/w/r/main" } },
    ["reused main null main /r []"],
  ],
  [
    "a worktree elsewhere",
    { worktrees: [MAIN, elsewhere] },
    new CliError(
      "worktree_exists_elsewhere",
      "b has a worktree at /x/b; pass --relocate to move it to /w/r/b",
      { existing: "/x/b", target: "/w/r/b" }
    ),
  ],
  [
    "--relocate",
    { relocate: true, worktrees: [MAIN, elsewhere] },
    [
      "relocate /x/b",
      `again ${ADD.slice(5)}`,
      "again fallback null background 0",
      "relocated tern linked b /w/r/b []",
    ],
  ],
  [
    "--relocate to a taken path",
    { relocate: true, targetTaken: true, worktrees: [MAIN, elsewhere] },
    new CliError(
      "path_conflict",
      "/w/r/b exists and is not the worktree of b",
      { path: "/w/r/b" }
    ),
  ],
  [
    "a worktree whose folder is gone",
    { worktrees: [MAIN, worktree({ prunable: true })] },
    ["prune git -C /r worktree remove /x/b", ADD, WARM, CREATED],
  ],
  [
    "the omp checkout of a pull request without ompPrHeadRef",
    { target: samePr, worktrees: [MAIN, omp] },
    ["reused omp linked pr-7 /o/pr-7 []"],
  ],
  [
    "the omp checkout of a pull request of the head branch",
    { ompPrHeadRef: "b", target: samePr, worktrees: [MAIN, omp] },
    ["reused omp linked pr-7 /o/pr-7 []"],
  ],
  [
    "the omp checkout of a different head branch",
    { ompPrHeadRef: "c", target: samePr, worktrees: [MAIN, omp] },
    [ADD, WARM, CREATED],
  ],
  [
    "a pr-<n> worktree outside the omp root",
    { target: samePr, worktrees: [MAIN, { ...omp, owner: "tern" }] },
    [ADD, WARM, CREATED],
  ],
  [
    "an omp pr-<n> worktree whose folder is gone",
    { target: samePr, worktrees: [MAIN, { ...omp, prunable: true }] },
    [ADD, WARM, CREATED],
  ],
  [
    "a checkout on the branch",
    {
      managed: [{ ...left, branch: "b", path: "/m/x" }],
      ovnfs: "/bin/ovnfs",
      targetTaken: true,
    },
    ["reused tern checkout b /m/x []"],
  ],
  [
    "--new for a branch of a checkout",
    {
      local: false,
      managed: [{ ...left, branch: "b" }],
      ovnfs: "/bin/ovnfs",
      target: { isNew: true },
    },
    new CliError("bad_args", "branch b already exists"),
  ],
  [
    "a new checkout",
    { commonDir: "/g", ovnfs: "/bin/ovnfs" },
    [
      "checkout /bin/ovnfs r-b left=null",
      "spec b new=null detach=false track=false",
    ],
  ],
  [
    "a checkout that an earlier create left",
    {
      checkouts: [taken],
      managed: [left],
      ovnfs: "/bin/ovnfs",
      worktrees: [MAIN, worktree({ prunable: true })],
    },
    [
      "prune git -C /r worktree remove /x/b",
      "checkout /bin/ovnfs r-b left=/m/r-b",
      "spec b new=null detach=false track=false",
    ],
  ],
  [
    "a name of a checkout on a different branch",
    {
      checkouts: [taken],
      managed: [{ ...left, branch: "c" }],
      ovnfs: "/bin/ovnfs",
    },
    new CliError(
      "path_conflict",
      "/m/r-b exists and is not the worktree of b",
      { path: "/m/r-b" }
    ),
  ],
  [
    "a name of a checkout that tern-wt does not manage",
    { checkouts: [taken], ovnfs: "/bin/ovnfs" },
    new CliError(
      "path_conflict",
      "/m/r-b exists and is not the worktree of b",
      { path: "/m/r-b" }
    ),
  ],
];

describe(planCreate, () => {
  it.each(ROWS)("decides for %s", (_name, row, expected) => {
    expect(outcome(row)).toStrictEqual(expected);
  });
});
