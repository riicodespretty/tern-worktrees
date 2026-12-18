import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";

/**
 * `config`: the options file with each default filled in. A bad options file gives `config_invalid`.
 *
 * @param args - The arguments that the `config` command gets.
 * @returns The options file with each default filled in.
 */
export const run = (args: string[]) => {
  parseArgs({ args, options: {} });

  return loadConfig();
};
