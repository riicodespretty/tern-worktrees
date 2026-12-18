import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  spawnCli,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { Json, RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { vi } from "vite-plus/test";

/** The sandbox, the temporary home folder and the repository `aoyama` of a black-box test of `create`. */
export interface CreateSetup {
  sandbox: Sandbox;
  home: string;
  repo: RepoFixture;
}

/**
 * Makes the sandbox and a temporary home folder for `bin/tern-wt`. Call it in `beforeEach`.
 *
 * @returns The sandbox and the home folder.
 */
export const useCreateSandbox = () => {
  const sandbox = useSandbox();
  const home = tempDir("home");
  vi.stubEnv("HOME", home);

  return { home, sandbox };
};

/**
 * Makes the sandbox, a temporary home folder, and the repository `aoyama` with the branch `feature/x` on `origin`. Call it in `beforeEach`.
 *
 * @returns The sandbox, the home folder and the repository.
 */
export const setUpCreate = async () => {
  const { home, sandbox } = useCreateSandbox();
  const repo = await tmpRepo("aoyama");
  await repo.pushBranch("feature/x");

  const setup: CreateSetup = { home, repo, sandbox };

  return setup;
};

/** What a caller of `bin/tern-wt create` sees: the exit status, standard error, and the lines and JSON value of standard output. */
export interface CreateRun {
  json: Json;
  lines: number;
  status: number | null;
  stderr: string;
}

/**
 * Runs `bin/tern-wt create` with `args` and parses its standard output.
 *
 * @param args - The arguments that `create` gets.
 * @returns The exit status, standard error, the count of output lines and the parsed output.
 */
export const runCreate = (...args: string[]) => {
  const { status, stderr, stdout } = spawnCli(["create", ...args]);

  const result: CreateRun = {
    // SAFETY: each tern-wt command prints one JSON document on standard output.
    json: JSON.parse(stdout) as Json,
    lines: stdout.split("\n").length - 1,
    status,
    stderr,
  };

  return result;
};

/**
 * The {@link CreateRun} of a success: exit 0, one JSON line with `json`, and empty standard error.
 *
 * @param json - The output of the command, or the part of it that a test matches.
 * @returns The run that the test must get.
 */
export const succeeded = (json: Json) => ({
  json,
  lines: 1,
  status: 0,
  stderr: "",
});

/**
 * The {@link CreateRun} of a failure: exit 1, the error envelope on one line, and the message with a line break on standard error.
 *
 * @param code - The error code.
 * @param message - The error message.
 * @param extra - The added fields of the error.
 * @returns The run that the test must get.
 */
export const failed = (
  code: string,
  message: string,
  extra: Record<string, Json> = {}
) => ({
  json: { error: { code, message, ...extra } },
  lines: 1,
  status: 1,
  stderr: `${message}\n`,
});

/**
 * Writes `options` as the options file of the sandbox.
 *
 * @param sandbox - The sandbox of the test.
 * @param options - The keys of the options file.
 */
export const writeOptions = (
  sandbox: Sandbox,
  options: Record<string, Json>
) => {
  writeFileSync(
    path.join(sandbox.pluginData, "config.json"),
    JSON.stringify(options)
  );
};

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
