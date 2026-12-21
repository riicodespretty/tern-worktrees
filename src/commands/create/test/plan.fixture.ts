import type { CreateFacts, ListedWorktree } from "@/commands/create/facts.ts";
import { planCreate } from "@/commands/create/plan.ts";
import type { AddSpec, CreatePlan, Placed } from "@/commands/create/plan.ts";
import type { Config } from "@/config/config.ts";
import type { BackgroundStep, Plan, Step } from "@/core/plan.ts";

/** A row of the plan table: the facts that are not as in {@link BASE}, the `--relocate` flag and the `pool` key of the options file. */
export type Row = Omit<Partial<CreateFacts>, "target"> & {
  target?: Partial<CreateFacts["target"]>;
  relocate?: boolean;
  poolOn?: boolean;
};

/** The main checkout `/r` on `main`. */
export const MAIN: ListedWorktree = {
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
  origin: { github: null, present: true, url: "/o" },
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

const stepText = (step: BackgroundStep) => {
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

const pruned = (plan: { prune: Step[] }) =>
  plan.prune.map((step) => `prune ${line(step)}`);

const againLines = (again: () => Plan<Placed>) => {
  try {
    const plan = again();

    return [
      ...plan.steps.map((step) => `again ${line(step)}`),
      `again fallback ${plan.fallback?.map(line).join("; ") ?? "null"} background ${plan.background.length}`,
    ];
  } catch (error) {
    return [`again throws ${String(error)}`];
  }
};

const summary = (plan: CreatePlan) => {
  switch (plan.via) {
    case "reuse": {
      return [...pruned(plan), placedLine(plan.placed)];
    }

    case "relocate": {
      return [
        `relocate ${plan.existing.path}`,
        ...againLines(plan.again),
        placedLine(plan.placed),
      ];
    }

    case "omp": {
      return [
        ...pruned(plan),
        `omp ${plan.omp}`,
        specLine(plan.spec),
        placedLine(plan.placed),
      ];
    }

    case "checkout": {
      return [
        ...pruned(plan),
        `checkout ${plan.bin} ${plan.name} left=${plan.left}`,
        specLine(plan.spec),
      ];
    }

    case "git": {
      return [
        ...pruned(plan),
        ...plan.plan.steps.map((step) => `step ${line(step)}`),
        ...(plan.plan.fallback ?? []).map((step) => `fallback ${line(step)}`),
        ...plan.plan.background.map((step) => `background ${stepText(step)}`),
        placedLine(plan.plan.result),
      ];
    }

    default: {
      throw new Error("a plan with an unknown via");
    }
  }
};

/** The facts of `row`: {@link BASE} with the facts and the target fields that the row gives. */
export const factsOf = ({
  target,
  ...over
}: Omit<Row, "poolOn" | "relocate">) =>
  ({
    ...BASE,
    ...over,
    target: { ...BASE.target, ...target },
  }) satisfies CreateFacts;

/** The plan of `row` as one line for each step and value, or the error that `planCreate` throws. */
export const outcome = ({ relocate = false, poolOn = true, ...row }: Row) => {
  const facts = factsOf(row);

  try {
    return summary(
      planCreate({ relocate }, { ...CONFIG, pool: poolOn }, facts)
    );
  } catch (error) {
    return error;
  }
};
