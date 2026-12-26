import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";

/** `config`: returns the options file with every default filled in. A bad options file fails with `config_invalid`. */
export const run = (args: string[]) => {
  parseArgs({ args, options: {} });

  return loadConfig();
};
