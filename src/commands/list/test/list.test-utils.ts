import path from "node:path";

import { git, tmpRepo, useSandbox } from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";

/** The sandbox and the repository of a test of `list`. */
export interface ListSetup {
  sandbox: Sandbox;
  repo: RepoFixture;
}

let current: ListSetup | null = null;

/**
 * Makes the sandbox and the repository `aoyama`. Call it in `beforeEach`.
 *
 * @returns The sandbox and the repository.
 */
export const setUpList = async (): Promise<ListSetup> => {
  const sandbox = useSandbox();
  current = { repo: await tmpRepo("aoyama"), sandbox };

  return current;
};

/**
 * The worktree root of the sandbox.
 *
 * @returns The path of the worktree root.
 */
export const worktreeRootDir = (): string => {
  if (!current) {
    throw new Error("call setUpList before the list helpers");
  }

  return path.join(current.sandbox.wtHome, "worktrees");
};

/**
 * Adds a worktree of `target` at `origin/main` in the folder `dirName` of the worktree root.
 *
 * @param target - The repository that gets the worktree.
 * @param dirName - The folder name of the worktree.
 * @param flags - The flags that `git worktree add` gets before the folder.
 * @returns The folder of the worktree.
 */
export const addWorktree = async (
  target: RepoFixture,
  dirName: string,
  ...flags: string[]
): Promise<string> => {
  const dir = path.join(worktreeRootDir(), path.basename(target.dir), dirName);
  await git(
    target.dir,
    "worktree",
    "add",
    "--quiet",
    ...flags,
    dir,
    "origin/main"
  );

  return dir;
};
