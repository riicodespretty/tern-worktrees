import path from "node:path";

import type { Repo } from "@test/harness/repo.ts";
import { spawned } from "@test/harness/tools.ts";

/** The fields of a `remove` result that a test changes. */
export interface Override {
  branch?: string | null;
  branchDeleted?: boolean;
  branchKept?: string | null;
  dryRun?: boolean;
  warnings?: unknown[];
}

/** The branch of the linked worktree of a test. */
export const BRANCH = "feature/x";

/** The warning of a branch that the merge check finds not merged. */
export const NOT_MERGED = `kept local branch ${BRANCH}: not merged`;

/** The fields of a result that keeps the branch as not merged. Its warnings are {@link NOT_MERGED}, followed by `warnings`. */
export const notMerged = (...warnings: unknown[]) => ({
  branchDeleted: false,
  branchKept: "not_merged",
  warnings: [NOT_MERGED, ...warnings],
});

/** The error envelope of `code` and `message`, with `extra` fields. */
export const failed = (code: string, message: string, extra = {}) => ({
  error: { code, message, ...extra },
});

/** The git calls of the test that have `word` as one of their arguments. */
export const gitCalls = (word: string) =>
  spawned().filter((call) => call[0] === "git" && call.includes(word));

/** The git command name of each git process of the test, sorted. */
export const gitVerbs = () =>
  spawned()
    .filter((call) => call[0] === "git")
    .map((call) => call[3])
    .toSorted();

/** The paths, the readers and the expected result of the linked worktrees of `repo`. */
export const useWorktrees = (repo: Repo) => {
  const root = () => path.join(repo.home, "tern-wt", "worktrees");
  const wt = (slug = "feature-x") => path.join(root(), "repo", slug);
  const trash = () => path.join(root(), ".trash");

  const add = async (...from: string[]) => {
    await repo.git("worktree", "add", "-q", "-b", BRANCH, wt(), ...from);

    return wt();
  };

  const commitIn = async (dir: string, message = "work") => {
    await repo.git("-C", dir, "commit", "-q", "--allow-empty", "-m", message);

    const head = await repo.git("-C", dir, "rev-parse", "HEAD");

    return head.trim();
  };

  const listed = async () => {
    const porcelain = await repo.git("worktree", "list", "--porcelain");

    return porcelain.split("\n").filter((line) => line.startsWith("worktree "));
  };

  const hasBranch = async () => {
    const branches = await repo.git("branch", "--list", BRANCH);

    return branches.trim() !== "";
  };

  const removed = (over: Override = {}) => ({
    branch: BRANCH,
    branchDeleted: true,
    branchKept: null,
    closedBlocks: [],
    removed: wt(),
    repo: repo.root,
    warnings: [],
    ...over,
  });

  return { add, commitIn, hasBranch, listed, removed, root, trash, wt };
};
