import { readdirSync } from "node:fs";
import path from "node:path";

import {
  git,
  submoduleRepo,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { vi } from "vite-plus/test";

/** The sandbox and the repository of a relocation test. */
export interface RelocationSetup {
  sandbox: Sandbox;
  repo: RepoFixture;
}

let current: RelocationSetup | null = null;

const active = () => {
  if (!current) {
    throw new Error("call setUpRelocation before the relocation helpers");
  }

  return current;
};

/**
 * Makes the sandbox and the repository `aoyama` with the branch `feature/x` on `origin`. Call it in `beforeEach`.
 *
 * @returns The sandbox and the repository that the helpers of this file use.
 */
export const setUpRelocation = async () => {
  const sandbox = useSandbox();
  const repo = await tmpRepo("aoyama", "feature/x");
  current = { repo, sandbox };

  return current;
};

/**
 * The staging folders of a relocation in the temporary folder of the sandbox.
 *
 * @returns The names of the staging folders.
 */
export const stagingDirs = () =>
  readdirSync(active().sandbox.tmp).filter((name) =>
    name.startsWith("tern-wt-carry-")
  );

/** Lets git add a submodule from a local folder, in each git process. */
export const allowFileProtocol = () => {
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
  vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
};

/**
 * Adds a worktree of `branch` in a temporary folder that is not in the worktree root, as a different tool can do.
 *
 * @param branch - The branch or commit of the worktree.
 * @param flags - The flags that `git worktree add` gets.
 * @returns The folder of the worktree.
 */
export const outsideWorktree = async (branch: string, ...flags: string[]) => {
  const dir = path.join(tempDir("orca"), "wt");
  await git(
    active().repo.dir,
    "worktree",
    "add",
    "--quiet",
    ...flags,
    dir,
    branch
  );

  return dir;
};

/**
 * Puts in place of the repository of the test the repository of {@link submoduleRepo}: `aoyama` with the branch `feature/s`, which holds the
 * submodule `sub`, on `origin`, and no local `feature/s`. Returns the new repository, which the helpers of this file then use.
 *
 * @returns The new repository.
 */
export const useSubmoduleBranch = async () => {
  const repo = await submoduleRepo();
  current = { ...active(), repo };

  return repo;
};

/**
 * Adds a worktree of `feature/s` in a temporary folder that is not in the worktree root, with its submodule initialized.
 *
 * @returns The folder of the worktree.
 */
export const submoduleWorktree = async () => {
  const old = await outsideWorktree(
    "origin/feature/s",
    "--track",
    "-b",
    "feature/s"
  );

  await git(
    old,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "--quiet",
    "update",
    "--init"
  );

  return old;
};
