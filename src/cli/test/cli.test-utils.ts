import type { Json } from "@test/sandbox.test-utils.ts";

import { main } from "@/cli/cli.ts";
import { CliError } from "@/core/proc/proc.ts";

/** Runs one tern-wt command through `main` and parses its standard output. */
export const cliJson = async (argv: string[]) => {
  const { stdout } = await main(argv, () => "");

  // SAFETY: each tern-wt command prints one JSON document on standard output.
  return JSON.parse(stdout) as Json;
};

/** The {@link CliError} that `promise` rejects with. Throws when it resolves, or when it rejects with a different error. */
export const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CliError) {
      return error;
    }

    throw error;
  }

  throw new Error("the promise resolved");
};
