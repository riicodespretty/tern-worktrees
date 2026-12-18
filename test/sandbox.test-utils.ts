import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, vi } from "vite-plus/test";

import { buildRepo } from "../scripts/repo.fixture.ts";
import type { RepoFixture } from "../scripts/repo.fixture.ts";

/** The checkout that the tests run in. */
export const REPO_DIR = path.resolve(import.meta.dirname, "..");

/** The directory that holds the fake `gh`, `omp`, `ovnfs` and `tern`. */
export const FIXTURE_BIN = path.join(REPO_DIR, "test", "fixtures", "bin");

const created: string[] = [];

let current: Sandbox | null = null;

afterEach(() => {
  vi.unstubAllEnvs();
  current = null;

  for (const dir of created.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/**
 * Makes a temporary directory, with symbolic links resolved, that the next `afterEach` removes.
 *
 * @param label - The word that goes in the name of the directory.
 * @returns The path of the new directory.
 */
export const tempDir = (label: string): string => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), `twt-${label}-`));
  created.push(dir);

  return dir;
};

/** The failure of a program that a helper runs, with the error code of the CLI for that program. */
export class ProgramError extends Error {
  readonly code: string;

  /**
   * Makes the failure of a program.
   *
   * @param code - The error code of the CLI for the program.
   * @param message - The command, its exit status and its standard error.
   */
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProgramError";
    this.code = code;
  }
}

/**
 * Runs `file` with `args`, with standard input closed, and returns its `stdout`. Throws a {@link ProgramError} with `code` when it exits
 * with a status other than 0.
 *
 * @param file - The program to run.
 * @param args - The arguments of the program.
 * @param code - The error code of the failure.
 * @returns The standard output of the program.
 */
const runMust = async (
  file: string,
  args: string[],
  code: string
): Promise<string> => {
  const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    stdout.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk);
  });
  await once(child, "close");

  if (child.exitCode !== 0) {
    throw new ProgramError(
      code,
      `${file} ${args.join(" ")} exited ${String(child.exitCode)}: ${Buffer.concat(stderr).toString()}`
    );
  }

  return Buffer.concat(stdout).toString();
};

/**
 * Runs `git -C <cwd> <args>` and returns its `stdout`. Throws when git exits with a status other than 0.
 *
 * @param cwd - The directory that git runs in.
 * @param args - The arguments that git gets after `-C <cwd>`.
 * @returns The standard output of git.
 */
export const git = async (cwd: string, ...args: string[]): Promise<string> =>
  await runMust("git", ["-C", cwd, ...args], "git_failed");

/** The global git config of a sandbox: no git command starts a background maintenance or `gc` process after it. */
const GIT_CONFIG =
  "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[receive]\n\tautogc = false\n";

/** The temporary directories and files of a test. */
export interface Sandbox {
  wtHome: string;
  pluginData: string;
  configDir: string;
  ternDir: string;
  ternLog: string;
  ghDir: string;
  ghLog: string;
  ompDir: string;
  ompLog: string;
  ovnfsDir: string;
  ovnfsLog: string;
  tmp: string;
}

const activeSandbox = (): Sandbox => {
  if (!current) {
    throw new Error("call useSandbox before the fake gh and tern helpers");
  }

  return current;
};

/**
 * Stubs each environment variable that the CLI reads to a temporary directory or a fake. Call it in `beforeEach`.
 *
 * @returns The temporary directories and log files of the test.
 */
export const useSandbox = (): Sandbox => {
  const root = tempDir("sandbox");

  const sandbox: Sandbox = {
    configDir: path.join(root, "tern-config"),
    ghDir: path.join(root, "gh"),
    ghLog: path.join(root, "gh.log"),
    ompDir: path.join(root, "omp"),
    ompLog: path.join(root, "omp.log"),
    ovnfsDir: path.join(root, "ovnfs"),
    ovnfsLog: path.join(root, "ovnfs.log"),
    pluginData: path.join(root, "plugin-data"),
    ternDir: path.join(root, "tern"),
    ternLog: path.join(root, "tern.log"),
    tmp: path.join(root, "tmp"),
    wtHome: path.join(root, "tern-wt"),
  };

  for (const dir of [
    sandbox.configDir,
    sandbox.ghDir,
    sandbox.ompDir,
    sandbox.pluginData,
    sandbox.ternDir,
    sandbox.tmp,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  mkdirSync(sandbox.wtHome, { mode: 0o700 });
  const gitConfig = path.join(root, "gitconfig");
  writeFileSync(gitConfig, GIT_CONFIG);
  vi.stubEnv("TERN_WT_HOME", sandbox.wtHome);
  vi.stubEnv("TERN_PLUGIN_DATA", sandbox.pluginData);
  vi.stubEnv("TERN_CONFIG_DIR", sandbox.configDir);
  vi.stubEnv("TERN_BIN", path.join(FIXTURE_BIN, "tern"));
  vi.stubEnv("TERN_EXE", "");
  vi.stubEnv("TERN_PANE", "");
  vi.stubEnv("FAKE_TERN_DIR", sandbox.ternDir);
  vi.stubEnv("FAKE_TERN_LOG", sandbox.ternLog);
  vi.stubEnv("FAKE_TERN_FAIL", "");
  vi.stubEnv("FAKE_TERN_WAIT_STATUS", "");
  vi.stubEnv("FAKE_TERN_GONE_BEFORE_CLOSE", "");
  vi.stubEnv("FAKE_GH_DIR", sandbox.ghDir);
  vi.stubEnv("FAKE_GH_LOG", sandbox.ghLog);
  vi.stubEnv("TERN_WT_OMP", path.join(root, "no-omp"));
  vi.stubEnv("FAKE_OMP_DIR", sandbox.ompDir);
  vi.stubEnv("FAKE_OMP_LOG", sandbox.ompLog);
  vi.stubEnv("FAKE_OMP_FAIL", "");
  vi.stubEnv("FAKE_OMP_WARN", "");
  vi.stubEnv("TERN_WT_OVNFS", path.join(root, "no-ovnfs"));
  vi.stubEnv("FAKE_OVNFS_DIR", sandbox.ovnfsDir);
  vi.stubEnv("FAKE_OVNFS_LOG", sandbox.ovnfsLog);
  vi.stubEnv("FAKE_OVNFS_FAIL", "");

  for (const name of [
    "OMP_WORKTREE_DIR",
    "OMP_PROFILE",
    "PI_PROFILE",
    "PI_CONFIG_DIR",
    "PI_CODING_AGENT_DIR",
    "XDG_DATA_HOME",
  ]) {
    vi.stubEnv(name, "");
  }

  for (const name of [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_CONFIG",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
    "GIT_DIR",
    "GIT_GRAFT_FILE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_OBJECT_DIRECTORY",
    "GIT_PREFIX",
    "GIT_REPLACE_REF_BASE",
    "GIT_SHALLOW_FILE",
    "GIT_WORK_TREE",
  ]) {
    vi.stubEnv(name, undefined);
  }

  vi.stubEnv("GIT_AUTHOR_NAME", "Test");
  vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.com");
  vi.stubEnv("GIT_COMMITTER_NAME", "Test");
  vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.com");
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("TMPDIR", sandbox.tmp);
  vi.stubEnv("PATH", `${FIXTURE_BIN}:${process.env.PATH ?? ""}`);
  current = sandbox;

  return sandbox;
};

export type { RepoFixture } from "../scripts/repo.fixture.ts";

/**
 * Builds a {@link RepoFixture} with a clone directory that has the name `name`. Call it after {@link useSandbox}.
 *
 * @param name - The name of the clone directory.
 * @returns The new repository fixture.
 */
export const tmpRepo = async (name = "repo"): Promise<RepoFixture> =>
  await buildRepo(git, tempDir("repo"), name, "test\n");

/**
 * Puts a fake `git` first on `PATH`. It runs the shell `script`, and then passes the call to the git that was on `PATH` before the shim.
 * The script sees the arguments as `$1` and up, and `exit` in the script stops the call. Returns the directory of the fake.
 *
 * @param script - The shell code that the fake `git` runs before the real git.
 * @returns The directory of the fake `git`.
 */
export const gitShim = async (script: string): Promise<string> => {
  const dir = tempDir("git-shim");

  const realGitPath = await runMust(
    "sh",
    ["-c", "command -v git"],
    "git_failed"
  );

  writeFileSync(
    path.join(dir, "git"),
    `#!/bin/sh\n${script}\nexec '${realGitPath.trim()}' "$@"\n`,
    { mode: 0o755 }
  );
  vi.stubEnv("PATH", `${dir}:${process.env.PATH ?? ""}`);

  return dir;
};

/**
 * Makes `git remote get-url origin` answer `repoUrl`, so the commands see a GitHub origin. Returns the directory of the fake git.
 *
 * @param repoUrl - The URL that the fake git prints for `origin`.
 * @returns The directory of the fake git.
 */
export const useGithubOrigin = async (
  repoUrl = "https://github.com/virtusize/aoyama.git"
): Promise<string> =>
  await gitShim(
    `if [ "$3 $4 $5" = "remote get-url origin" ]; then echo '${repoUrl}'; exit 0; fi`
  );

/**
 * Logs the arguments of each git call, one line for each call. Returns the log file for {@link readLog}.
 *
 * @returns The path of the log file.
 */
export const logGitCalls = async (): Promise<string> => {
  const log = path.join(tempDir("git-log"), "git.log");
  await gitShim(`printf '%s\\n' "$*" >>'${log}'`);

  return log;
};

/**
 * Reads the lines of a log file. Returns an empty list when the file is not there.
 *
 * @param file - The path of the log file.
 * @returns The lines of the file, or an empty list when the file is not there.
 */
export const readLog = (file: string): string[] =>
  existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n") : [];

/**
 * The lines that the fake `gh` logged, one for each call.
 *
 * @returns The logged lines of the fake `gh`.
 */
export const ghLog = (): string[] => readLog(activeSandbox().ghLog);

/**
 * The lines that the fake `tern` logged, one for each call.
 *
 * @returns The logged lines of the fake `tern`.
 */
export const ternLog = (): string[] => readLog(activeSandbox().ternLog);

/**
 * The lines that the fake `omp` logged, one for each call.
 *
 * @returns The logged lines of the fake `omp`.
 */
export const ompLog = (): string[] => readLog(activeSandbox().ompLog);

/**
 * The lines that the fake `ovnfs` logged, one for each call.
 *
 * @returns The logged lines of the fake `ovnfs`.
 */
export const ovnfsLog = (): string[] => readLog(activeSandbox().ovnfsLog);

/** The omp settings that {@link useOmp} gives the fake `omp`. */
export interface FakeOmpSettings {
  clone: boolean;
  base?: string;
}

/**
 * The text that `omp config list --json` prints for `settings`. A setting without a value has no `value` key.
 *
 * @param settings - The omp settings that the text holds.
 * @returns The JSON text of the settings.
 */
export const ompConfigJson = (settings: FakeOmpSettings): string =>
  JSON.stringify({
    "worktree.base":
      settings.base === undefined
        ? { type: "string" }
        : { type: "string", value: settings.base },
    "worktree.clone": { type: "boolean", value: settings.clone },
  });

/**
 * Installs the fake `omp` with `settings`, clears `TERN_WT_HOME`, and sets `HOME` to a temporary directory, so the omp worktree root applies.
 * Without `settings.base` the root is `<HOME>/.omp/wt`. Returns the home directory. Call it after {@link useSandbox}.
 *
 * @param settings - The omp settings that the fake `omp` gets.
 * @returns The temporary home directory.
 */
export const useOmp = (settings: FakeOmpSettings): string => {
  const userHome = tempDir("home");
  writeFileSync(
    path.join(activeSandbox().ompDir, "config.json"),
    ompConfigJson(settings)
  );
  vi.stubEnv("TERN_WT_OMP", path.join(FIXTURE_BIN, "omp"));
  vi.stubEnv("TERN_WT_HOME", "");
  vi.stubEnv("HOME", userHome);

  return userHome;
};

/**
 * Installs the fake `ovnfs` as the ovnfs binary. Returns the folder that holds its checkouts. Call it after {@link useSandbox}.
 *
 * @returns The folder that holds the checkouts of the fake.
 */
export const useOvnfs = (): string => {
  vi.stubEnv("TERN_WT_OVNFS", path.join(FIXTURE_BIN, "ovnfs"));

  return path.join(activeSandbox().ovnfsDir, "mount");
};

/**
 * Opens the checkout `name` of `source` at its HEAD with the fake `ovnfs`, as an agent or `create` can do. Returns its folder.
 *
 * @param source - The repository that the checkout comes from.
 * @param name - The name of the new checkout.
 * @returns The folder of the new checkout.
 */
export const addFakeCheckout = async (
  source: string,
  name: string
): Promise<string> => {
  const stdout = await runMust(
    path.join(FIXTURE_BIN, "ovnfs"),
    ["new", source, "--name", name, "--rev", "HEAD"],
    "ovnfs_failed"
  );

  return stdout.trim();
};

/** What {@link useOvnfsWrapper} changes in the answers of the fake `ovnfs`. */
export interface OvnfsWrapper {
  /** Entries that `ls --json` lists after the checkouts of the fake. */
  extra?: Json[];
  /** The text that `status --json` prints. Without it, the wrapper prints the answer of the fake. */
  status?: string;
}

/**
 * Installs a wrapper of the fake `ovnfs` as the ovnfs binary. Its `ls --json` lists the checkouts of the fake in reverse order, then `extra`.
 * Each other call goes to the fake, which logs it. Returns the folder that holds the checkouts. Call it after {@link useSandbox}.
 *
 * @returns The folder that holds the checkouts.
 */
export const useOvnfsWrapper = ({
  extra = [],
  status,
}: OvnfsWrapper): string => {
  const bin = path.join(tempDir("ovnfs-wrapper"), "ovnfs");
  writeFileSync(
    bin,
    `#!${process.execPath}
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
const out = execFileSync(${JSON.stringify(path.join(FIXTURE_BIN, "ovnfs"))}, args, { encoding: 'utf-8' });
const status = ${JSON.stringify(status ?? null)};
if (args[0] === 'ls') {
  const list = JSON.parse(out);
  process.stdout.write(JSON.stringify({ ...list, checkouts: [...list.checkouts.reverse(), ...${JSON.stringify(extra)}] }));
} else {
  process.stdout.write(args[0] === 'status' && status !== null ? status : out);
}
`,
    { mode: 0o755 }
  );
  vi.stubEnv("TERN_WT_OVNFS", bin);

  return path.join(activeSandbox().ovnfsDir, "mount");
};

/**
 * Makes the fake `gh` print `body` when it gets `args`.
 *
 * @param args - The arguments that the fake `gh` gets.
 * @param body - The text that the fake `gh` prints.
 */
export const ghFixture = (args: string[], body: string): void => {
  const key = args.join("_").replaceAll(/[/ ]/gu, "_");
  writeFileSync(path.join(activeSandbox().ghDir, `${key}.json`), body);
};

/**
 * Gives the path of the managed worktree `dirName` for the repository `repoName`, in the worktree root of the sandbox.
 *
 * @param dirName - The folder name of the worktree.
 * @param repoName - The name of the repository.
 * @returns The path of the managed worktree.
 */
export const managedPath = (dirName: string, repoName = "aoyama"): string =>
  path.join(activeSandbox().wtHome, "worktrees", repoName, dirName);

/**
 * Gives the current branch of the checkout at `dir`.
 *
 * @param dir - The folder of the checkout.
 * @returns The name of the current branch.
 */
export const headName = async (dir: string): Promise<string> => {
  const out = await git(dir, "rev-parse", "--abbrev-ref", "HEAD");

  return out.trim();
};

/**
 * Makes the fake `gh pr view 7` answer with pull request 7 of `virtusize/aoyama`, with the head branch `headRefName`. When `fork` is true, the pull request comes from a fork.
 *
 * @param headRefName - The head branch of the pull request.
 */
export const ghPrView = (
  headRefName = "feature/x",
  { fork = false } = {}
): void => {
  ghFixture(
    [
      "pr",
      "view",
      "7",
      "--repo",
      "virtusize/aoyama",
      "--json",
      "number,headRefName,isCrossRepository",
    ],
    JSON.stringify({ headRefName, isCrossRepository: fork, number: 7 })
  );
};

/**
 * Makes the fake `gh` answer the default-branch query for `nameWithOwner` with `branch`.
 *
 * @param nameWithOwner - The repository in `owner/name` form.
 * @param branch - The default branch that the fake `gh` prints.
 */
export const ghDefaultBranchFixture = (
  nameWithOwner: string,
  branch: string
): void => {
  ghFixture(
    [
      "repo",
      "view",
      nameWithOwner,
      "--json",
      "defaultBranchRef",
      "--jq",
      ".defaultBranchRef.name",
    ],
    `${branch}\n`
  );
};

/**
 * Makes the fake `tern ls` print the text `content`, so a test can give it bad JSON.
 *
 * @param content - The text that the fake `tern ls` prints.
 */
export const writeTernLsRaw = (content: string): void => {
  writeFileSync(path.join(activeSandbox().ternDir, "ls.json"), content);
};

/** A pane of a tab in the output of the fake `tern ls`. */
export interface FakeTernBlock {
  id: number;
  cwd: string | null;
  title: string;
  program: string;
}

/** The output of the fake `tern ls`: the sessions with their tabs, and the parked panes. */
export interface FakeTernListing {
  sessions: {
    id: number;
    name: string;
    tabs: { id: number; name: string | null; blocks: FakeTernBlock[] }[];
  }[];
  detached?: FakeTernBlock[];
}

/**
 * Makes the fake `tern ls` print `listing`.
 *
 * @param listing - The listing that the fake `tern ls` prints as JSON.
 */
export const writeTernListing = (listing: FakeTernListing): void => {
  writeTernLsRaw(JSON.stringify(listing));
};

/**
 * Makes the fake `tern ls` list one session for each key of `dirsBySession`. Each directory gets one tab with one block.
 *
 * @param dirsBySession - The directories of the tabs for each session name.
 */
export const writeTernLs = (dirsBySession: Record<string, string[]>): void => {
  const allDirs = Object.values(dirsBySession).flat();

  const sessions = Object.entries(dirsBySession).map(([name, dirs], index) => ({
    name,
    id: index + 1,
    tabs: dirs.map((cwd) => {
      const id = allDirs.indexOf(cwd) + 1;

      return {
        id,
        blocks: [{ cwd, id, program: "sh", title: "sh" }],
        name: "tab",
      };
    }),
  }));

  writeTernListing({ sessions });
};

/**
 * Makes git ignore `patterns` in each repository and submodule, through the global `core.excludesFile`. Call it after {@link useSandbox}.
 *
 * @param patterns - The ignore patterns that git gets.
 */
export const ignoreGlobally = async (...patterns: string[]): Promise<void> => {
  const excludes = path.join(tempDir("excludes"), "ignore");
  writeFileSync(excludes, `${patterns.join("\n")}\n`);
  await git(
    path.dirname(excludes),
    "config",
    "--global",
    "core.excludesFile",
    excludes
  );
};

/** The git setting that lets a test add a submodule from a local folder. */
export const ALLOW_FILE_PROTOCOL = "protocol.file.allow=always";

/**
 * Adds the managed worktree of the branch `feature/s` of `repo`, which holds the initialized submodule `sub`. Returns its folder.
 *
 * @param repo - The repository fixture that gets the worktree.
 * @returns The folder of the new worktree.
 */
export const subWorktree = async (repo: RepoFixture): Promise<string> => {
  const sub = await tmpRepo("sub");
  await git(repo.dir, "switch", "--quiet", "-c", "feature/s");
  await git(
    repo.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "add",
    sub.dir,
    "sub"
  );
  await git(repo.dir, "commit", "--quiet", "-m", "add sub");
  await git(repo.dir, "push", "--quiet", "origin", "feature/s");
  await git(repo.dir, "switch", "--quiet", "main");
  await git(repo.dir, "branch", "--quiet", "-D", "feature/s");
  const dir = managedPath("feature-s");
  await git(
    repo.dir,
    "worktree",
    "add",
    "--quiet",
    "--track",
    "-b",
    "feature/s",
    dir,
    "origin/feature/s"
  );
  await git(
    dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "update",
    "--init"
  );

  return dir;
};

/**
 * Builds a main checkout with the submodule `outer`, which holds the submodule `inner`, the two initialized and pushed. Returns its folder.
 *
 * @returns The folder of the main checkout.
 */
export const nestedSubmodules = async (): Promise<string> => {
  const inner = await tmpRepo("inner");
  const outer = await tmpRepo("outer");
  await git(
    outer.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "add",
    inner.dir,
    "inner"
  );
  await git(outer.dir, "commit", "--quiet", "-m", "add inner");
  await git(outer.dir, "push", "--quiet", "origin", "main");
  const repo = await tmpRepo();
  await git(
    repo.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "add",
    outer.origin,
    "outer"
  );
  await git(
    repo.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "update",
    "--init",
    "--recursive"
  );
  await git(repo.dir, "commit", "--quiet", "-m", "add outer");

  return repo.dir;
};

/**
 * Writes each file of `files`, a path relative to `dir`, with its content, and makes its parent folders.
 *
 * @param dir - The folder that holds the files.
 * @param files - The content of each file, by relative path.
 */
export const writeFiles = (
  dir: string,
  files: Record<string, Buffer | string>
): void => {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  }
};

/**
 * Makes a FIFO for each of `names` in a new temporary folder. A process that opens a FIFO waits for a process that opens it the other way, so a
 * test can await a signal of a real process.
 *
 * @param names - The file name of each FIFO.
 * @returns The path of each FIFO, in the order of `names`.
 */
export const fifos = (...names: string[]): string[] => {
  const folder = tempDir("fifos");
  const paths = names.map((name) => path.join(folder, name));

  spawnSync("/usr/bin/mkfifo", paths);

  return paths;
};

/**
 * Runs `bin/tern-wt` with `args` and returns its exit status and output. The process reads `input` on its standard input.
 *
 * @param args - The arguments that `bin/tern-wt` gets.
 * @param input - The text that the process reads on its standard input.
 * @returns The exit status, standard error and standard output of the command.
 */
export const spawnCli = (args: string[], input = "") => {
  const result = spawnSync(path.join(REPO_DIR, "bin", "tern-wt"), args, {
    encoding: "utf-8",
    input,
  });

  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

/** The folder of the contract fixtures, which the Luau tests also read. `argv.json` holds the arguments of each plugin call, and each other file is the parsed standard output of one real CLI call. */
const CONTRACT_DIR = path.join(REPO_DIR, "test", "fixtures", "contract");

/** A parsed JSON value. */
export type Json =
  | boolean
  | number
  | string
  | null
  | Json[]
  | { [key: string]: Json };

/**
 * The fixture test/fixtures/contract/<name>.json, with each `{{key}}` replaced by `vars[key]` in JSON string form. Throws on a placeholder without a value.
 *
 * @param name - The file name of the fixture without `.json`.
 * @param vars - The value of each placeholder key.
 * @returns The parsed JSON value of the filled fixture.
 */
export const contract = (name: string, vars: Record<string, string>): Json => {
  const text = readFileSync(path.join(CONTRACT_DIR, `${name}.json`), "utf-8");

  const filled = text.replaceAll(
    /\{\{(?<key>\w+)\}\}/gu,
    (_match, key: string) => {
      if (!Object.hasOwn(vars, key)) {
        throw new Error(`${name}.json: no value for {{${key}}}`);
      }

      return JSON.stringify(vars[key]).slice(1, -1);
    }
  );

  // SAFETY: each contract fixture is a JSON document, and each placeholder is in a JSON string.
  return JSON.parse(filled) as Json;
};
