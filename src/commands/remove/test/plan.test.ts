import { describe, expect, it } from "vite-plus/test";

import type { RemoveFacts } from "@/commands/remove/facts.ts";
import { planRemove, sweepStep } from "@/commands/remove/plan.ts";
import type { Config, Teardown } from "@/config/config.ts";
import type { BackgroundStep, Step } from "@/core/plan.ts";
import { CliError } from "@/core/proc/proc.ts";

type Row = Partial<RemoveFacts> & {
  dryRun?: boolean;
  force?: boolean;
  teardown?: Teardown;
};

const WORK = {
  blocking: [],
  carried: [],
  changes: [],
  fetchWarning: null,
  links: [],
  untrackedDots: false,
};

const TRASH = { dir: "/w/.trash", entries: [], next: "/w/.trash/n" };

const OLD = { age: 61_000, path: "/w/.trash/o" };

const BASE: RemoveFacts = {
  base: "main",
  branch: "b",
  fetch: { done: false, warning: null },
  held: true,
  located: { gitDir: "/r/.git/worktrees/b", kind: "linked", root: "/r" },
  locked: null,
  mainTip: "c1",
  merged: false,
  origin: { github: null, present: true, url: "/o" },
  tabs: { busy: [], others: [], own: [], warnings: ["tabs not closed: x"] },
  target: "/w/r/b",
  tip: "c1",
  trash: TRASH,
  work: WORK,
};

const CHECKOUT: Row = {
  fetch: { done: true, warning: "fetch failed: no" },
  held: false,
  located: { bin: "/ovnfs", kind: "checkout", name: "r-b", root: "/r" },
  merged: false,
  target: "/m/r-b",
};

const text = (step: BackgroundStep) => {
  const at = step.cwd === undefined ? "" : `(${step.cwd}) `;

  return `${at}${step.tool} ${step.args.join(" ")}`;
};

const line = (step: Step) =>
  [
    text(step),
    ...(step.undo ? [`undo ${text(step.undo)}`] : []),
    ...(step.retry
      ? [`retry on ${step.retry.when}: ${step.retry.args.join(" ")}`]
      : []),
  ].join(" | ");

const outcome = ({
  dryRun = false,
  force = false,
  teardown = "worktree+merged-branch",
  ...over
}: Row) => {
  const args = {
    "close-busy-tabs": false,
    "dry-run": dryRun,
    "keep-tab": false,
    target: "/w/r/b",
    force,
  };

  const config: Config = {
    checkout: "auto",
    cloneRoot: "/c",
    hotkeys: { new: [] },
    issueBranch: { fixLabels: [] },
    pool: true,
    rebuildable: {},
    setup: {},
    teardown,
  };

  try {
    const { branch, check, plan, sweep } = planRemove(args, config, {
      ...BASE,
      ...over,
    });

    const { result } = plan;
    const tested = branch.kind === "ask-remote" ? ` test ${branch.test}` : "";

    return [
      ...plan.steps.map((step) => `step ${line(step)}`),
      ...(plan.fallback ?? []).map((step) => `fallback ${line(step)}`),
      ...plan.background.map((step) => `background ${text(step)}`),
      ...(check
        ? [
            `check ${check.entry} ${check.headFile} tip ${check.tip}`,
            ...check.advance.map((step) => `advance ${line(step)}`),
            `lock ${line(check.lock)}`,
            `back ${line(check.back)}`,
            ...check.restore.map((step) => `restore ${line(step)}`),
          ]
        : []),
      ...sweep.map((step) => `sweep ${text(step)}`),
      `branch ${branch.kind} ${"at" in branch ? branch.at : branch.kept}${tested}`,
      `result ${result.branch} ${result.removed} ${result.repo} ${JSON.stringify(result.warnings)}`,
    ];
  } catch (error) {
    return error;
  }
};

const REMOVE =
  "git -C /r -c status.showUntrackedFiles=all worktree remove /w/r/b | retry on working trees containing submodules cannot be moved or removed: -C /r worktree remove --force /w/r/b";

const FORCED = "git -C /r worktree remove --force /w/r/b";

const DETACH =
  "step git -C /w/r/b update-ref --no-deref HEAD c1 c1 | undo git -C /w/r/b symbolic-ref HEAD refs/heads/b";

const MOVE = "step git -C /r worktree move /w/r/b /w/.trash/n";

const sweep = (entry: string) =>
  `sweep (/w/.trash) git --git-dir ${entry}/.git -c status.showUntrackedFiles=all worktree remove ${entry}`;

const LOCK =
  "lock git -C /r worktree lock --reason tern-wt remove could not move it back to /w/r/b /w/.trash/n";

const BACK = "back git -C /r worktree move --force --force /w/.trash/n /w/r/b";

const UNLOCK = "restore git -C /r worktree unlock /w/r/b";

const CHECK = [
  "check /w/.trash/n /r/.git/worktrees/b/HEAD tip c1",
  "advance git -C /w/.trash/n update-ref refs/heads/b HEAD c1",
  LOCK,
  BACK,
  UNLOCK,
  "restore git -C /w/r/b symbolic-ref HEAD refs/heads/b",
];

const RESULT = 'result b /w/r/b /r ["tabs not closed: x"]';

const TRASHED = [DETACH, MOVE, `fallback ${REMOVE}`, ...CHECK];

const DOTS: Row = {
  trash: { ...TRASH, entries: [OLD] },
  work: { ...WORK, untrackedDots: true },
};

const NOT_HELD =
  "branch b not deleted: the main checkout has commits on it that the checkout does not hold";

const RM = "step ovnfs rm --force r-b";

const busy = {
  described: "7 in tab 1 (vim, pid 9)",
  reported: { block: 7, process: { name: "vim", pid: 9 }, session: 2, tab: 1 },
};

const ROWS: [string, Row, unknown][] = [
  [
    "a busy block, also with work to lose",
    {
      tabs: { ...BASE.tabs, busy: [busy, busy] },
      work: { ...WORK, changes: ["?? x"] },
    },
    new CliError(
      "busy_tabs",
      "Busy blocks: 7 in tab 1 (vim, pid 9), 7 in tab 1 (vim, pid 9). Pass --close-busy-tabs to close them after the user agrees",
      { blocks: [busy.reported, busy.reported] }
    ),
  ],
  [
    "work to lose",
    { work: { ...WORK, blocking: [".env"], changes: ["?? x"] } },
    new CliError(
      "dirty_worktree",
      "/w/r/b has work that removing it would lose",
      {
        changes: ["?? x"],
        existing: "/w/r/b",
        files: ["?? x", "!! .env"],
        hardToRebuild: [".env"],
      }
    ),
  ],
  [
    "--force with no work read",
    { force: true, work: null },
    ["branch ask-remote c1 test c1", RESULT],
  ],
  [
    "a clean linked worktree",
    {},
    [...TRASHED, "branch ask-remote c1 test c1", RESULT],
  ],
  [
    "a trash folder with an entry moved there 60 s ago, and one that a different run may still check",
    {
      trash: {
        ...TRASH,
        entries: [
          { age: 60_000, path: "/w/.trash/o" },
          { age: 59_999, path: "/w/.trash/y" },
        ],
      },
    },
    [
      DETACH,
      MOVE,
      `fallback ${REMOVE}`,
      ...CHECK,
      sweep("/w/.trash/o"),
      "branch ask-remote c1 test c1",
      RESULT,
    ],
  ],
  [
    "a locked worktree, which git refuses",
    { locked: "", trash: { ...TRASH, entries: [OLD] } },
    [
      `step ${REMOVE}`,
      sweep("/w/.trash/o"),
      "branch ask-remote c1 test c1",
      RESULT,
    ],
  ],
  [
    "a dry run of a locked worktree with a reason",
    { dryRun: true, locked: "in use\n" },
    new CliError(
      "git_failed",
      "/w/r/b is locked: in use. git worktree remove refuses a locked worktree without --force"
    ),
  ],
  [
    "a dry run of a locked worktree with a blank reason",
    { dryRun: true, locked: " \n" },
    new CliError(
      "git_failed",
      "/w/r/b is locked. git worktree remove refuses a locked worktree without --force"
    ),
  ],
  [
    "a dry run of a locked worktree with --force",
    { dryRun: true, force: true, locked: "", work: null },
    ["branch ask-remote c1 test c1", RESULT],
  ],
  [
    "a trash folder that is not a plain folder",
    { trash: null },
    [`step ${REMOVE}`, "branch ask-remote c1 test c1", RESULT],
  ],
  [
    "submodule entries",
    { work: { ...WORK, links: ["sub"] } },
    [`step ${REMOVE}`, "branch ask-remote c1 test c1", RESULT],
  ],
  [
    "an unborn branch",
    { mainTip: null, tip: null },
    [`step ${REMOVE}`, "branch ask-remote null test refs/heads/b", RESULT],
  ],
  [
    "a detached HEAD",
    { branch: null },
    [
      MOVE,
      `fallback ${REMOVE}`,
      "check /w/.trash/n /r/.git/worktrees/b/HEAD tip null",
      LOCK,
      BACK,
      UNLOCK,
      "branch keep null",
      'result null /w/r/b /r ["tabs not closed: x"]',
    ],
  ],
  [
    "untracked dot files, with a stale trash entry",
    DOTS,
    [
      DETACH,
      MOVE,
      `fallback ${FORCED}`,
      ...CHECK,
      sweep("/w/.trash/o"),
      "branch ask-remote c1 test c1",
      RESULT,
    ],
  ],
  [
    "untracked dot files in a locked worktree",
    { ...DOTS, locked: "" },
    [
      `step ${FORCED}`,
      sweep("/w/.trash/o"),
      "branch ask-remote c1 test c1",
      RESULT,
    ],
  ],
  [
    "untracked dot files with a trash folder that is not a plain folder",
    { ...DOTS, trash: null },
    [`step ${FORCED}`, "branch ask-remote c1 test c1", RESULT],
  ],
  [
    "untracked dot files on an unborn branch",
    { ...DOTS, mainTip: null, tip: null },
    [
      `step ${FORCED}`,
      sweep("/w/.trash/o"),
      "branch ask-remote null test refs/heads/b",
      RESULT,
    ],
  ],
  [
    "the policy worktree",
    { teardown: "worktree" },
    [
      ...TRASHED,
      "branch keep policy",
      'result b /w/r/b /r ["tabs not closed: x"]',
    ],
  ],
  [
    "the policy worktree+branch",
    { teardown: "worktree+branch" },
    [...TRASHED, "branch delete c1", RESULT],
  ],
  [
    "a linked branch merged by local data",
    { merged: true },
    [...TRASHED, "branch delete c1", RESULT],
  ],
  [
    "a checkout branch that only the checkout has",
    { ...CHECKOUT, mainTip: null },
    [RM, "branch keep null", 'result b /m/r-b /r ["tabs not closed: x"]'],
  ],
  [
    "a checkout that does not hold the branch of the main checkout",
    CHECKOUT,
    [
      RM,
      "branch keep not_deleted",
      `result b /m/r-b /r ${JSON.stringify([NOT_HELD, "tabs not closed: x"])}`,
    ],
  ],
  [
    "a checkout under the policy worktree",
    { ...CHECKOUT, teardown: "worktree" },
    [RM, "branch keep policy", 'result b /m/r-b /r ["tabs not closed: x"]'],
  ],
  [
    "a merged checkout branch, after a failed fetch",
    { ...CHECKOUT, held: true, merged: true },
    [
      RM,
      "branch delete c1",
      'result b /m/r-b /r ["tabs not closed: x","fetch failed: no"]',
    ],
  ],
  [
    "a checkout branch that local data does not show merged",
    { ...CHECKOUT, held: true },
    [
      RM,
      "branch ask-remote c1 test c1",
      'result b /m/r-b /r ["tabs not closed: x","fetch failed: no"]',
    ],
  ],
  [
    "a held checkout branch under worktree+branch",
    { ...CHECKOUT, held: true, teardown: "worktree+branch" },
    [RM, "branch delete c1", 'result b /m/r-b /r ["tabs not closed: x"]'],
  ],
];

describe(sweepStep, () => {
  it.each([
    [false, sweep("/w/.trash/o")],
    [
      true,
      "sweep (/w/.trash) git --git-dir /w/.trash/o/.git worktree remove --force /w/.trash/o",
    ],
  ])("with untracked dot files %s, gives %s", (untrackedDots, expected) => {
    expect(
      `sweep ${text(sweepStep("/w/.trash/o", untrackedDots))}`
    ).toStrictEqual(expected);
  });
});

describe(planRemove, () => {
  it.each(ROWS)("plans %s", (_name, row, expected) => {
    expect(outcome(row)).toStrictEqual(expected);
  });
});
