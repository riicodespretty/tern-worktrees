import { runCli, useCliSandbox } from "@test/blackbox.test-utils.ts";
import { git, tmpRepo } from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";

/** The sandbox, the temporary home folder and the repository `aoyama` of a black-box test of `create`. */
export interface CreateSetup {
  sandbox: Sandbox;
  home: string;
  repo: RepoFixture;
}

/**
 * Makes the sandbox, a temporary home folder, and the repository `aoyama` with the branch `feature/x` on `origin`. Call it in `beforeEach`.
 *
 * @returns The sandbox, the home folder and the repository.
 */
export const setUpCreate = async () => {
  const { home, sandbox } = useCliSandbox();
  const repo = await tmpRepo("aoyama", "feature/x");

  return { home, repo, sandbox } satisfies CreateSetup;
};

/**
 * Runs `bin/tern-wt create` with `args`, as {@link runCli} does.
 *
 * @param args - The arguments after `create`.
 * @returns What {@link runCli} gives.
 */
export const runCreate = async (...args: string[]) =>
  await runCli(["create", ...args]);

/**
 * The commit that `rev` names in the repository at `dir`.
 *
 * @param dir - The folder of the repository.
 * @param rev - The revision to read.
 * @returns The full commit ID.
 */
export const commitOf = async (dir: string, rev: string) => {
  const out = await git(dir, "rev-parse", rev);

  return out.trim();
};

/**
 * The paths of the worktrees that `git worktree list` gives for the repository at `dir`.
 *
 * @param dir - The folder of the repository.
 * @returns The path of each worktree.
 */
export const worktreePaths = async (dir: string) => {
  const listing = await git(dir, "worktree", "list", "--porcelain");

  return listing
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
};
