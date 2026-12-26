import { defineConfig } from "vite-plus";

import oxfmtConfig from "./oxfmt.config.ts";
import oxlintConfig from "./oxlint.config.ts";

export default defineConfig({
  fmt: oxfmtConfig,
  lint: {
    ...oxlintConfig,
    options: { ...oxlintConfig.options, denyWarnings: true, typeCheck: true },
  },
  // eslint-disable-next-line sort-keys
  staged: {
    "*.luau": "stylua --respect-ignores",
    "*.{md,ts}": "vale --no-skip --minAlertLevel=error",
    "*": "vp check --fix",
  },
});
