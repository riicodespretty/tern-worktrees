import { commandHelp, overview } from "@/cli/usage.ts";
import { loadConfig } from "@/config/config.ts";
import { CliError } from "@/core/proc.ts";

/** What the process prints and how it exits. */
export interface CliResult {
  code: 0 | 1;
  stdout: string;
  stderr: string;
}

/** A command module: `run(args, input)` returns the JSON result of the command, or a Promise of it. `input` reads standard input. */
export interface CommandModule {
  run: (args: string[], input: () => string) => object | Promise<object>;
}

/** Finds the command module for a command name. */
export type CommandLoader = (name: string) => Promise<CommandModule>;

const COMMAND_NAME = /^[a-z-]+$/u;

/**
 * Returns `name` when it is lowercase letters and dashes only, the form of a command module name. Else it throws `bad_args`.
 *
 * @param name - The command name to check.
 * @returns The same `name` when it has the form of a command module name.
 */
const checkCommandName = (name: string): string => {
  if (!COMMAND_NAME.test(name)) {
    throw new CliError("bad_args", `unknown command ${name}`);
  }

  return name;
};

/**
 * Makes a {@link CommandLoader} that checks the name, then imports the module with `importCommand`. A module that fails to load gives `bad_args`.
 *
 * @param importCommand - The function that imports the command module for a name.
 * @returns A loader that checks the name before it imports the module.
 */
export const commandLoader =
  (importCommand: CommandLoader): CommandLoader =>
  async (name) => {
    checkCommandName(name);

    try {
      return await importCommand(name);
    } catch {
      throw new CliError("bad_args", `unknown command ${name}`);
    }
  };

const loadCommand = commandLoader(
  async (name) =>
    // SAFETY: each module in `commands/` exports `run(args)`.
    (await import(`../commands/${name}/${name}.ts`)) as CommandModule
);

const toCliError = (cause: unknown): CliError => {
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

const HELP_FLAGS = new Set(["--help", "-h"]);

/**
 * The help text that `name` and `args` ask for, or null when they ask for none. `help <topic>` with a topic that is not a command throws `bad_args`. A help flag after `--` belongs to the command.
 *
 * @param name - The first word of the command line, or an empty string when there is none.
 * @param args - The words of the command line after the command name.
 * @returns The help text that the command line asks for, or null when it asks for none.
 */
const helpFor = (name: string, args: string[]): string | null => {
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

/**
 * Runs one `tern-wt` command and returns its JSON output and exit code, or the help text that `argv` asks for. A failure gives the error envelope.
 *
 * @param argv - The command line words after the program name.
 * @param input - The function that reads standard input, for a command that reads it.
 * @param load - The loader that finds the command module for a name.
 * @returns The exit code and the text for standard output and standard error.
 */
export const main = async (
  argv: string[],
  input: () => string,
  load: CommandLoader = loadCommand
): Promise<CliResult> => {
  const [name = "", ...args] = argv;

  try {
    const help = helpFor(name, args);

    if (help !== null) {
      return { code: 0, stderr: "", stdout: help };
    }

    loadConfig();
    const command = await load(name);
    const result = await command.run(args, input);

    return { code: 0, stderr: "", stdout: `${JSON.stringify(result)}\n` };
  } catch (error) {
    const failure = toCliError(error);

    const envelope = {
      error: { code: failure.code, message: failure.message, ...failure.extra },
    };

    return {
      code: 1,
      stderr: `${failure.message}\n`,
      stdout: `${JSON.stringify(envelope)}\n`,
    };
  }
};
