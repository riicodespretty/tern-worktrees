import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { jsPluginSettings, selectJsPlugins } from "ultracite/oxlint/js-plugins";
import vitest from "ultracite/oxlint/vitest";

const jsPlugins = selectJsPlugins(["github", "jsdoc-js", "sonarjs", "tsdoc"]);

export default defineConfig({
  categories: { correctness: "warn", suspicious: "warn" },
  extends: [core, vitest, jsPlugins, antiSlop],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "styles/**",
    "types/**",
    "coverage/**",
    "reports/**",
    ".stryker-tmp/**",
  ],
  jsPlugins: [
    ...(jsPlugins.jsPlugins ?? []),
    { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    "./lint/no-relative-import-paths.ts",
  ],
  options: { typeAware: true },
  plugins: [...(core.plugins ?? []), "vitest"],
  rules: {
    complexity: ["error", 15],
    "no-relative-import-paths/no-relative-import-paths": [
      "error",
      { allowSameFolder: false, prefix: "@", rootDir: "src" },
    ],
    "sonarjs/cognitive-complexity": ["error", 15],
    "typescript/no-unsafe-type-assertion": "off",
    "vite-plus/prefer-vite-plus-imports": "error",
  },
  settings: jsPluginSettings,
});
