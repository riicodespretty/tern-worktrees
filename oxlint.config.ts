import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { jsPluginSettings, selectJsPlugins } from "ultracite/oxlint/js-plugins";
import vitest from "ultracite/oxlint/vitest";

const jsPlugins = selectJsPlugins(["github", "sonarjs"]);

export default defineConfig({
  categories: { correctness: "warn", suspicious: "warn" },
  extends: [core, vitest, antiSlop, jsPlugins],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "styles/**",
    "types/**",
    "coverage/**",
    "reports/**",
    ".stryker-tmp/**",
  ],
  jsPlugins: jsPlugins.jsPlugins,
  plugins: [...(core.plugins ?? []), "vitest"],
  rules: { "typescript/no-unsafe-type-assertion": "off" },
  settings: jsPluginSettings,
});
