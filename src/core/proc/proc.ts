import { spawn } from "node:child_process";
import { once } from "node:events";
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

/** The added fields of the error envelope: a text, for example the conflicting path, a list of texts, for example the changed files, or a list of records, for example the busy blocks. */
export type ErrorExtra = Record<string, string | string[] | readonly object[]>;

/** A failure that the CLI reports with a code, a message and added fields. */
export class CliError extends Error {
  readonly code: ErrorCode;
  readonly extra: ErrorExtra;

  /**
   * Makes a failure with a code, a message and added fields.
   *
   * @param code - The error code of the envelope.
   * @param message - The text that tells what failed.
   * @param extra - The added fields of the envelope.
   */
  constructor(code: ErrorCode, message: string, extra: ErrorExtra = {}) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.extra = extra;
  }
}

/**
 * A {@link CliError} with the code `bad_args` and `message`.
 *
 * @param message - The text that tells the problem with the arguments.
 * @returns A `CliError` with the code `bad_args` and the given message.
 */
export const badArgs = (message: string) => new CliError("bad_args", message);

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

/**
 * Runs `argv`, waits for it to exit, and returns its output. The process reads `opts.input` on its standard input, then end of file. A process that exits
 * before it reads all of `opts.input` gives its exit status, not the error of the write.
 * A command that fails to start gives status 127 with the spawn error in `stderr`. A command that a signal stops gives status 1.
 *
 * @param argv - The command and its arguments.
 * @param opts - The folder where the process runs, the added env vars, and the text for its standard input.
 * @returns The exit status, standard output and standard error of the process.
 */
export const run = async (argv: string[], opts: RunOptions = {}) => {
  const [command, ...args] = argv;

  const child = spawn(command, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
  });

  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    stdout.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk);
  });
  // oxlint-disable-next-line no-empty-function -- The exit status of the process tells the result, not a write to a process that exited.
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
 * Runs `argv` and returns its `stdout`, or throws a `CliError` with `code` when it exits with a status other than 0.
 *
 * @param argv - The command and its arguments.
 * @param code - The error code of the `CliError` when the command fails.
 * @param opts - The folder where the process runs, the added env vars, and the text for its standard input.
 * @returns The standard output of the command.
 */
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
