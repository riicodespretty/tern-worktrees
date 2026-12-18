import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  managedPath,
  readLog,
  tmpRepo,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { expect } from "vite-plus/test";

import type { TernProcess } from "@/tern/tern.ts";

/** The sandbox and the repository of a test of `remove`. */
export interface RemovalSetup {
  sandbox: Sandbox;
  repo: RepoFixture;
}

let current: RemovalSetup | null = null;

const active = (): RemovalSetup => {
  if (!current) {
    throw new Error("call setUpRemoval before the remove helpers");
  }

  return current;
};

/**
 * Makes the sandbox, the repository `aoyama` with the branch `feature/x` on `origin`, and a fake `tern ls` with one empty session.
 * Call it in `beforeEach`.
 *
 * @returns The sandbox and the repository.
 */
export const setUpRemoval = async (): Promise<RemovalSetup> => {
  const sandbox = useSandbox();
  const repo = await tmpRepo("aoyama");
  await repo.pushBranch("feature/x");
  writeTernLs({ work: [] });
  current = { repo, sandbox };

  return current;
};

/** A process ID that no process has. */
export const UNUSED_PID = 4_194_305;

/** An idle `zsh`, in the form of `tern process`. */
export const shell: TernProcess = {
  argv: ["/bin/zsh"],
  cwd: "/private/tmp",
  name: "zsh",
  pid: UNUSED_PID,
};

/** A running omp agent, in the form of `tern process`. */
export const agent: TernProcess = {
  argv: ["omp"],
  cwd: "/private/tmp",
  name: "19.4.0",
  pid: 42_340,
};

/**
 * The part of `process` that `busy_tabs` reports: its `name` and its `pid`.
 *
 * @returns An object that holds only the `name` and the `pid` of the process.
 */
export const reported = ({
  name,
  pid,
}: TernProcess): Pick<TernProcess, "name" | "pid"> => ({ name, pid });

/**
 * Makes the fake `tern process <block>` print `foreground` and `child`.
 *
 * @param block - The ID of the block.
 * @param foreground - The foreground process of the block.
 * @param child - The process that the block started.
 */
export const writeProcess = (
  block: number,
  foreground: TernProcess | null,
  child: TernProcess | null = shell
): void => {
  writeFileSync(
    path.join(active().sandbox.ternDir, `process-${block}.json`),
    JSON.stringify({
      child,
      foreground,
      group: foreground?.pid ?? child?.pid ?? null,
      pane: block,
    })
  );
};

/**
 * Adds the managed worktree `feature-x` at `origin/feature/x`, with `flags` for `git worktree add`.
 *
 * @param flags - The flags that `git worktree add` gets before the folder.
 * @returns The folder of the worktree.
 */
export const addManaged = async (flags: string[]): Promise<string> => {
  const dir = managedPath("feature-x");
  mkdirSync(path.dirname(dir), { recursive: true });
  await git(
    active().repo.dir,
    "worktree",
    "add",
    "--quiet",
    ...flags,
    dir,
    "origin/feature/x"
  );

  return dir;
};

/**
 * Adds the managed worktree of `feature/x` that tracks `origin/feature/x`.
 *
 * @returns The folder of the worktree.
 */
export const addFeature = async (): Promise<string> =>
  await addManaged(["--track", "-b", "feature/x"]);

/**
 * Writes the options file with the teardown policy `teardown`.
 *
 * @param teardown - The teardown policy.
 */
export const setTeardown = (teardown: string): void => {
  writeFileSync(
    path.join(active().sandbox.pluginData, "config.json"),
    JSON.stringify({ teardown })
  );
};

/**
 * Checks that the worktree at `dir` and the branch `feature/x` stay, and that the git log `log` has no removal.
 *
 * @param dir - The folder of the worktree.
 * @param log - The log file of the git calls.
 */
export const expectKept = async (dir: string, log: string): Promise<void> => {
  expect(existsSync(dir)).toBeTruthy();
  await expect(
    git(active().repo.dir, "rev-parse", "--verify", "refs/heads/feature/x")
  ).resolves.toMatch(/\S/u);
  expect(readLog(log).join("\n")).not.toMatch(/worktree remove|branch -D/u);
};
