import { spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants, readlinkSync, statSync } from "node:fs";
import path from "node:path";
import { finished } from "node:stream/promises";

/** The error codes the CLI reports in its error envelope. */
export type ErrorCode =
  | "bad_args"
  | "config_invalid"
  | "not_a_repo"
  | "not_cloned"
  | "not_managed"
  | "path_conflict"
  | "worktree_exists_elsewhere"
  | "dirty_worktree"
  | "busy_tabs"
  | "git_failed"
  | "gh_failed"
  | "omp_failed"
  | "ovnfs_failed"
  | "tern_failed";

/** The added fields of the error envelope: a text, a list of texts, or a list of records. */
type ErrorExtra = Record<string, string | string[] | readonly object[]>;

/** A failure that the CLI reports with a code, a message and added fields. */
export class CliError extends Error {
  readonly code: ErrorCode;
  readonly extra: ErrorExtra;

  /** Makes a failure with a code, a message and added fields. */
  constructor(code: ErrorCode, message: string, extra: ErrorExtra = {}) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.extra = extra;
  }
}

/** A {@link CliError} with the code `bad_args`. */
export const badArgs = (message: string) => new CliError("bad_args", message);

/** Returns the value of `action`. When `action` throws a {@link CliError}, adds the warning `<label>: <message>` to `warnings` and returns `fallback`. */
export const warnOnCliError = async <T>(
  warnings: string[],
  label: string,
  fallback: T,
  action: () => Promise<T>
) => {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof CliError)) {
      throw error;
    }

    warnings.push(`${label}: ${error.message}`);

    return fallback;
  }
};

/**
 * The values of `promises`, like `Promise.all`, but it waits for each promise to settle before it throws the first rejection in list
 * order, so that no process that one of them started outlives the call.
 */
export const allDone = async <const T extends readonly unknown[] | []>(
  promises: T
) => {
  await Promise.allSettled(promises);

  const values: { -readonly [K in keyof T]: Awaited<T[K]> } =
    await Promise.all(promises);

  return values;
};

/** Tells if `value` is a string. */
export const isString = (value: unknown): value is string =>
  typeof value === "string";

/** Tells if `value` is an array of strings. */
export const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);

/** Tells if `value` is a JSON object: not null and not an array. */
export const isJsonObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Tells if `file` is a regular file, or a link to one, that the user can run. */
export const isExecutableFile = (file: string) => {
  try {
    accessSync(file, constants.X_OK);

    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** What {@link gitProgram} reads on the disk: if a file is an executable file, and the target of a symbolic link or null. */
export interface DiskReader {
  isExecutable: (file: string) => boolean;
  readLink: (file: string) => string | null;
}

const XCRUN_GIT = "/usr/bin/git";
const XCODE_SELECT_LINK = "/var/db/xcode_select_link";

const DEFAULT_DEVELOPER_DIRS = [
  "/Applications/Xcode.app/Contents/Developer",
  "/Library/Developer/CommandLineTools",
];

const gitOnPath = (pathVar: string | undefined, disk: DiskReader) => {
  if (pathVar === undefined) {
    return null;
  }

  for (const dir of pathVar.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) {
      return null;
    }

    const file = path.join(dir, "git");

    if (disk.isExecutable(file)) {
      return file;
    }
  }

  return null;
};

const developerDirs = (env: NodeJS.ProcessEnv, disk: DiskReader) => {
  if (env.DEVELOPER_DIR !== undefined && env.DEVELOPER_DIR !== "") {
    return [env.DEVELOPER_DIR];
  }

  const selected = disk.readLink(XCODE_SELECT_LINK);

  return selected === null
    ? DEFAULT_DEVELOPER_DIRS
    : [path.resolve(path.dirname(XCODE_SELECT_LINK), selected)];
};

/**
 * The git to start. On macOS, when `PATH` gives the shim `/usr/bin/git` with no relative folder before it, it is the git of the
 * developer folder that the shim runs, which starts 3 times faster. The folder is the one `xcode-select` uses: `$DEVELOPER_DIR` alone,
 * else the target of `/var/db/xcode_select_link` alone, else the first of {@link DEFAULT_DEVELOPER_DIRS} with a git. In every other case, and
 * when that folder has no git, it is `git`, which the shim then runs or fails as before.
 */
export const gitProgram = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  disk: DiskReader
) => {
  if (gitOnPath(env.PATH, disk) !== XCRUN_GIT || platform !== "darwin") {
    return "git";
  }

  return (
    developerDirs(env, disk)
      .map((dir) => path.join(dir, "usr", "bin", "git"))
      .find(disk.isExecutable) ?? "git"
  );
};

const DISK: DiskReader = {
  isExecutable: isExecutableFile,
  readLink: (file) => {
    try {
      return readlinkSync(file);
    } catch {
      return null;
    }
  },
};

let chosenGit: { key: string; program: string } | undefined;

const gitFor = (env: NodeJS.ProcessEnv) => {
  const key = `${env.PATH}\0${env.DEVELOPER_DIR}`;

  if (chosenGit?.key !== key) {
    chosenGit = { key, program: gitProgram(process.platform, env, DISK) };
  }

  return chosenGit.program;
};

/** The exit status and output of a completed process. */
export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Where a process runs, the env vars it gets on top of `process.env`, and the text it reads on its standard input. */
export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
}

let ending: AbortSignal | undefined;

/**
 * Makes each process that {@link run} starts after this call end with SIGTERM when `signal` aborts, so a long-lived caller can end the
 * processes that it waits for. A process that {@link detach} started keeps running.
 */
export const endWhen = (signal: AbortSignal) => {
  ending = signal;
};

const MAX_PROCESSES = 8;
const waiting: EventTarget[] = [];
let running = 0;

const acquire = async () => {
  if (running < MAX_PROCESSES) {
    running += 1;

    return;
  }

  const slot = new EventTarget();
  waiting.push(slot);
  await once(slot, "free");
};

const release = () => {
  const slot = waiting.shift();

  if (slot) {
    slot.dispatchEvent(new Event("free"));
  } else {
    running -= 1;
  }
};

let spawnProcess = spawn;

/** Replaces the process spawner of {@link run} and {@link detach}, and returns a function that puts the earlier one back. */
export const useSpawner = (next: typeof spawn) => {
  const previous = spawnProcess;
  spawnProcess = next;

  return () => {
    spawnProcess = previous;
  };
};

const collect = async (argv: string[], opts: RunOptions) => {
  const [command, ...args] = argv;
  const env = { ...process.env, ...opts.env };

  const child = spawnProcess(command === "git" ? gitFor(env) : command, args, {
    cwd: opts.cwd,
    signal: ending,
    env,
  });

  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    stdout.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk);
  });
  // oxlint-disable-next-line no-empty-function -- the exit status tells the result, not a write to a process that exited.
  const stdinDone = finished(child.stdin).catch(() => {});
  child.stdin.end(opts.input);

  try {
    await Promise.all([once(child, "close"), stdinDone]);
  } catch (error) {
    return { status: 127, stderr: String(error), stdout: "" };
  }

  return {
    status: child.exitCode ?? 1,
    stderr: Buffer.concat(stderr).toString(),
    stdout: Buffer.concat(stdout).toString(),
  };
};

/**
 * Waits until fewer than 8 processes of this module run, then runs `argv` and returns its exit status and output. The status is 127 when
 * the process does not start or ends through {@link endWhen}, and 1 when another signal ends it.
 * For the program `git`, it runs the binary that {@link gitProgram} returns.
 */
export const run = async (argv: string[], opts: RunOptions = {}) => {
  await acquire();

  try {
    return await collect(argv, opts);
  } finally {
    release();
  }
};

/** Runs `argv` and returns its `stdout`. When the exit status is not 0, throws `code` with the trimmed `stderr`, or with `<program> exited <status>` when `stderr` is empty. */
export const must = async (
  argv: string[],
  code: ErrorCode,
  opts: RunOptions = {}
) => {
  const result = await run(argv, opts);

  if (result.status !== 0) {
    throw new CliError(
      code,
      result.stderr.trim() || `${argv[0]} exited ${result.status}`
    );
  }

  return result.stdout;
};

/** The {@link run}, {@link must} and success test of `program`, whose failure is `code`. */
export const tool = (program: string, code: ErrorCode) => ({
  must: async (args: string[], opts?: RunOptions) =>
    await must([program, ...args], code, opts),
  ok: async (args: string[], opts?: RunOptions) => {
    const result = await run([program, ...args], opts);

    return result.status === 0;
  },
  run: async (args: string[], opts?: RunOptions) =>
    await run([program, ...args], opts),
});

/** Starts `argv` in its own process group with no standard streams, and does not wait for it. */
export const detach = (argv: string[]) => {
  const [command, ...args] = argv;
  spawnProcess(command, args, { detached: true, stdio: "ignore" }).unref();
};
