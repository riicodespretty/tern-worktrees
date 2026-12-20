import { parseArgs } from "node:util";

import { cloneRepo, parseNameWithOwner } from "@/github/github.ts";

/**
 * `clone <owner/name>`: clones the GitHub repository into the clone root, or reuses the clone there.
 *
 * @param args - The arguments of the command, with the `owner/name` of the repository.
 * @returns The path of the clone and if this command cloned it.
 */
export const run = async (args: string[]) => {
  const { positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {},
  });

  return await cloneRepo(parseNameWithOwner("clone", positionals));
};
