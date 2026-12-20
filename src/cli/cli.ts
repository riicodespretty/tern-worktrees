import { commandHelp, overview } from "@/cli/usage.ts";
import { loadConfig } from "@/config/config.ts";
import { CliError } from "@/core/proc/proc.ts";

/** What the process prints and how it exits. */
export interface CliResult {
  code: 0 | 1;
  stdout: string;
  stderr: string;
}

interface CommandModule {
  run: (
    args: string[],
    input: () => string
  ) => object | null | Promise<object | null>;
}

const HELP_FLAGS = new Set(["--help", "-h"]);

const loadCommand = async (name: string) => {
  if (commandHelp(name) === null) {
    throw new CliError("bad_args", `unknown command ${name}`);
  }

  // SAFETY: each command of the usage table has the module `commands/<name>/<name>.ts`, which exports `run(args, input)`.
  return (await import(`../commands/${name}/${name}.ts`)) as CommandModule;
};

const toCliError = (cause: unknown) => {
  if (cause instanceof CliError) {
    return cause;
  }

  if (!(cause instanceof Error)) {
    return new CliError("git_failed", String(cause));
  }

  // SAFETY: a Node error has an optional string `code`, and other errors have no `code`.
  const { code } = cause as NodeJS.ErrnoException;

  return new CliError(
    code?.startsWith("ERR_PARSE_ARGS_") === true ? "bad_args" : "git_failed",
    cause.message
  );
};

const helpFor = (name: string, args: string[]) => {
  if (name === "" || name === "help" || HELP_FLAGS.has(name)) {
    const topic = name === "help" ? args.at(0) : undefined;

    if (topic === undefined) {
      return overview();
    }

    const help = commandHelp(topic);

    if (help === null) {
      throw new CliError("bad_args", `unknown command ${topic}`);
    }

    return help;
  }

  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);

  return flags.some((arg) => HELP_FLAGS.has(arg)) ? commandHelp(name) : null;
};

/** Runs one `tern-wt` command, or prints the help that `argv` asks for. A failure gives the error envelope and exit code 1. */
export const main = async (argv: string[], input: () => string) => {
  const [name = "", ...args] = argv;

  try {
    const help = helpFor(name, args);

    if (help !== null) {
      return { code: 0, stderr: "", stdout: help } satisfies CliResult;
    }

    loadConfig();
    const command = await loadCommand(name);
    const result = await command.run(args, input);

    return {
      code: 0,
      stderr: "",
      stdout: result === null ? "" : `${JSON.stringify(result)}\n`,
    } satisfies CliResult;
  } catch (error) {
    const failure = toCliError(error);

    const envelope = {
      error: { code: failure.code, message: failure.message, ...failure.extra },
    };

    return {
      code: 1,
      stderr: `${failure.message}\n`,
      stdout: `${JSON.stringify(envelope)}\n`,
    } satisfies CliResult;
  }
};
