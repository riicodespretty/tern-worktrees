import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  spawnCli,
  tempDir,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { Json, Sandbox } from "@test/sandbox.test-utils.ts";
import { vi } from "vite-plus/test";

/** The sandbox of a black-box test and its temporary home folder. */
export interface CliSandbox {
  sandbox: Sandbox;
  home: string;
}

/**
 * Makes the sandbox and a temporary `HOME` for the next `bin/tern-wt` process. Call it in `beforeEach`.
 *
 * @returns The sandbox and the home folder.
 */
export const useCliSandbox = () => {
  const sandbox = useSandbox();
  const home = tempDir("home");
  vi.stubEnv("HOME", home);

  return { home, sandbox } satisfies CliSandbox;
};

/**
 * Writes `text` as the options file of the sandbox.
 *
 * @param sandbox - The sandbox that holds the plugin data folder.
 * @param text - The text of the options file.
 * @returns The path of the options file.
 */
export const writeOptions = (sandbox: Sandbox, text: string) => {
  const file = path.join(sandbox.pluginData, "config.json");
  writeFileSync(file, text);

  return file;
};

/**
 * Makes the sandbox, a temporary `HOME` and an options file with a temporary clone root. Call it in `beforeEach`.
 *
 * @returns The sandbox, the home folder and the clone root.
 */
export const useCloneRoot = () => {
  const cli = useCliSandbox();
  const cloneRoot = tempDir("clones");
  writeOptions(cli.sandbox, JSON.stringify({ cloneRoot }));

  return { ...cli, cloneRoot };
};

/**
 * Makes a git repository at `dir`, with the remote `origin` at `origin` when given.
 *
 * @param dir - The folder of the new repository.
 * @param origin - The URL of `origin`.
 */
export const initRepo = async (dir: string, origin?: string) => {
  mkdirSync(dir, { recursive: true });
  await git(dir, "init", "--quiet");

  if (origin !== undefined) {
    await git(dir, "remote", "add", "origin", origin);
  }
};

/**
 * Runs `bin/tern-wt` with `args` and gives what a caller sees: the exit status, standard error, the JSON value of the first line of standard
 * output, and the text after that line, which is `[""]` for one JSON line.
 *
 * @param args - The arguments of `bin/tern-wt`.
 * @returns The exit status, standard error, the parsed first line and the text after it.
 */
export const runCli = async (args: string[]) => {
  const { status, stderr, stdout } = await spawnCli(args);
  const [line = "", ...rest] = stdout.split("\n");

  // SAFETY: each command prints one JSON value on the first line of standard output.
  return { json: JSON.parse(line) as Json, rest, status, stderr };
};

/**
 * What {@link runCli} gives for a success: exit 0, the one JSON line `result` and empty standard error.
 *
 * @param result - The output of the command, or the part of it that a test matches.
 * @returns The value that {@link runCli} gives.
 */
export const succeeded = (result: Json) => ({
  json: result,
  rest: [""],
  status: 0,
  stderr: "",
});

/**
 * What {@link runCli} gives for a failure: exit 1, the error envelope as one JSON line, and the message with a line break on standard error.
 *
 * @param code - The error code of the envelope.
 * @param message - The message of the envelope.
 * @param extra - The other fields of the envelope.
 * @returns The value that {@link runCli} gives.
 */
export const failed = (
  code: string,
  message: string,
  extra: Record<string, Json> = {}
) => ({
  json: { error: { code, message, ...extra } },
  rest: [""],
  status: 1,
  stderr: `${message}\n`,
});
