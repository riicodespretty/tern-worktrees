import type { Json } from "@test/sandbox.test-utils.ts";

import { main } from "@/cli/cli.ts";

/**
 * Runs one tern-wt command through `main` of src/cli/cli.ts, as the plugin does, and parses its standard output.
 *
 * @param argv - The arguments of the tern-wt command.
 * @returns The parsed JSON value of the standard output.
 */
export const cliJson = async (argv: string[]): Promise<Json> => {
  const { stdout } = await main(argv, () => "");

  // SAFETY: each tern-wt command prints one JSON document on standard output.
  return JSON.parse(stdout) as Json;
};
