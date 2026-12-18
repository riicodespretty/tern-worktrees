import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  addFakeCheckout,
  fifos,
  git,
  managedPath,
  spawnCli,
  tmpRepo,
  useOvnfs,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { Json, RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";

/** The sandbox and the repository `aoyama` of a black-box test of `remove`. */
export interface RemovalSetup {
  sandbox: Sandbox;
  repo: RepoFixture;
}

/** A process in the form of `tern process`. */
export interface PaneProcess {
  argv: string[];
  cwd: string | null;
  name: string;
  pid: number;
}

/** The two processes of a real job in the background: the shell `sh` and its job `cat`. */
export interface BackgroundJob {
  cat: PaneProcess;
  sh: PaneProcess;
}

let current: RemovalSetup | null = null;

let job: ChildProcess | null = null;

let jobInput: FileHandle | null = null;

const active = () => {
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
export const setUpRemoval = async () => {
  const sandbox = useSandbox();
  const repo = await tmpRepo("aoyama");
  await repo.pushBranch("feature/x");
  writeTernLs({ work: [] });
  current = { repo, sandbox };

  return current;
};

/**
 * Fetches `origin` in the repository of {@link setUpRemoval} and installs the fake `ovnfs`. Returns the folder that holds the checkouts.
 *
 * @returns The folder that holds the checkouts of the fake `ovnfs`.
 */
export const useCheckouts = async () => {
  await git(active().repo.dir, "fetch", "--quiet", "origin");

  return useOvnfs();
};

/**
 * Opens the checkout `name` of the repository at its HEAD with the fake `ovnfs`, then runs `git switch <switchArgs>` in it when given.
 *
 * @param switchArgs - The arguments that `git switch` gets in the checkout.
 * @param name - The name of the checkout.
 * @returns The folder of the checkout.
 */
export const openCheckout = async (
  switchArgs: string[] = [],
  name = "aoyama-feature-x"
) => {
  const dir = await addFakeCheckout(active().repo.dir, name);

  if (switchArgs.length > 0) {
    await git(dir, "switch", "--quiet", ...switchArgs);
  }

  return dir;
};

/**
 * Adds the managed worktree `feature-x` of the branch `feature/x` that tracks `origin/feature/x`.
 *
 * @returns The folder of the worktree.
 */
export const addFeature = async () => {
  const dir = managedPath("feature-x");
  mkdirSync(path.dirname(dir), { recursive: true });
  await git(
    active().repo.dir,
    "worktree",
    "add",
    "--quiet",
    "--track",
    "-b",
    "feature/x",
    dir,
    "origin/feature/x"
  );

  return dir;
};

/**
 * Adds the managed worktree of `feature/x` with one commit that `origin/main` does not hold.
 *
 * @returns The folder of the worktree.
 */
export const addUnmerged = async () => {
  const dir = await addFeature();
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", "wip");

  return dir;
};

/**
 * Writes the options file of the sandbox.
 *
 * @param options - The keys of the options file.
 */
export const writeOptions = (options: Record<string, Json>) => {
  writeFileSync(
    path.join(active().sandbox.pluginData, "config.json"),
    JSON.stringify(options)
  );
};

/**
 * Tells if the repository of {@link setUpRemoval} has the local branch `branch`.
 *
 * @param branch - The name of the branch.
 * @returns True when the local branch is there.
 */
export const hasBranch = async (branch: string) => {
  const listed = await git(active().repo.dir, "branch", "--list", branch);

  return listed.trim() !== "";
};

/**
 * Runs `bin/tern-wt remove <args>` as a process.
 *
 * @param args - The arguments after `remove`.
 * @returns The exit status, standard error, the parsed standard output, and `oneLine`: true when standard output is one line.
 */
export const runRemove = (...args: string[]) => {
  const { status, stderr, stdout } = spawnCli(["remove", ...args]);
  const output: unknown = JSON.parse(stdout);

  return {
    oneLine: stdout.indexOf("\n") === stdout.length - 1,
    output,
    status,
    stderr,
  };
};

/**
 * The result of {@link runRemove} for a success: exit 0, empty standard error and one JSON line.
 *
 * @param json - The JSON object, or a part of it for `toMatchObject`.
 * @returns The result that the test compares with {@link runRemove}.
 */
export const success = (json: Json) => ({
  oneLine: true,
  output: json,
  status: 0,
  stderr: "",
});

/**
 * The result of {@link runRemove} for a failure: exit 1, the error envelope as one JSON line, and the message and a line break on standard error.
 *
 * @param code - The error code.
 * @param message - The message of the error.
 * @param extra - The other fields of the error.
 * @returns The result that the test compares with {@link runRemove}.
 */
export const failure = (
  code: string,
  message: string,
  extra: Record<string, Json> = {}
) => ({
  oneLine: true,
  output: { error: { code, message, ...extra } },
  status: 1,
  stderr: `${message}\n`,
});

/**
 * Starts a real shell that runs `cat` in the background. Resolves once `cat` runs and waits on its input. Stop it with {@link stopBackgroundJob}.
 *
 * @returns The shell and its job, in the form of `tern process`.
 */
export const startBackgroundJob = async () => {
  const [input, pid] = fifos("input", "pid");

  job = spawn(
    "/bin/sh",
    ["-c", 'cat "$1" & echo $! > "$2"; wait', "sh", input, pid],
    { detached: true, stdio: "ignore" }
  );

  const catPid = await readFile(pid, "utf-8");
  jobInput = await open(input, "w");

  return {
    cat: { argv: ["cat"], cwd: null, name: "cat", pid: Number(catPid.trim()) },
    sh: { argv: ["sh"], cwd: null, name: "sh", pid: Number(job.pid) },
  } satisfies BackgroundJob;
};

/** Kills the shell of {@link startBackgroundJob} with its job. Call it in `afterEach`. */
export const stopBackgroundJob = async () => {
  if (job?.pid !== undefined) {
    process.kill(-job.pid, "SIGKILL");
  }

  await jobInput?.close();
  job = null;
  jobInput = null;
};
