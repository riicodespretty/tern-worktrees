import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { jsPluginSettings, selectJsPlugins } from "ultracite/oxlint/js-plugins";
import landmines from "ultracite/oxlint/landmines";
import vitest from "ultracite/oxlint/vitest";

const jsPlugins = selectJsPlugins(["github", "jsdoc-js", "sonarjs", "tsdoc"]);

const REAL_WAIT = "Await the real operation or a signal of a real process.";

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
    ...(landmines.jsPlugins ?? []),
    { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    "./lint/no-relative-import-paths.ts",
  ],
  options: { typeAware: true },
  overrides: [
    {
      files: ["**/*.test.ts", "**/*.test-utils.ts"],
      rules: {
        "vitest/no-restricted-vi-methods": [
          "error",
          {
            advanceTimersByTime: REAL_WAIT,
            advanceTimersByTimeAsync: REAL_WAIT,
            runAllTimers: REAL_WAIT,
            runAllTimersAsync: REAL_WAIT,
            setSystemTime: REAL_WAIT,
            useFakeTimers: REAL_WAIT,
          },
        ],
      },
    },
    {
      files: ["**/*.blackbox.test.ts", "**/*.test-utils.ts", "**/*.fixture.ts"],
      rules: {
        "github/filenames-match-regex": [
          "error",
          "^[a-z0-9-]+(\\.blackbox)?\\.(test|test-utils|fixture)$",
        ],
      },
    },
    {
      files: ["test/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["@/**", "**/src/**"],
                message:
                  "A file in test/ starts bin/tern-wt and does not import src/.",
              },
            ],
          },
        ],
      },
    },
  ],
  plugins: [...(core.plugins ?? []), "vitest"],
  rules: {
    complexity: ["error", 15],
    "landmines-structure/colocated-tests": "error",
    "landmines-structure/package-exports": "error",
    "landmines-structure/test-file-names": "error",
    "landmines-testing/no-fixed-sleep": "error",
    "landmines-testing/no-flake-masking": "error",
    "landmines-testing/no-test-doubles": "error",
    "landmines-testing/no-unsignaled-poll": "error",
    "landmines-testing/strict-msw": "error",
    "max-lines": [
      "error",
      { max: 500, skipBlankLines: true, skipComments: true },
    ],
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
