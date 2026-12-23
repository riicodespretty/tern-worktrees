import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { jsPluginSettings, selectJsPlugins } from "ultracite/oxlint/js-plugins";
import landmines from "ultracite/oxlint/landmines";
import vitest from "ultracite/oxlint/vitest";

const jsPlugins = selectJsPlugins(["github", "jsdoc-js", "sonarjs", "tsdoc"]);

const REAL_WAIT = "Await the real operation or a signal of a real process.";

const PURE_PLAN =
  "A plan decides from facts: it reads no file and starts no process.";

export default defineConfig({
  categories: { correctness: "warn", suspicious: "warn" },
  extends: [core, vitest, jsPlugins, landmines, antiSlop],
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
  ],
  options: { typeAware: true },
  overrides: [
    {
      files: ["test/**/*.blackbox.test.ts"],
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
      files: ["**/*.blackbox.test.ts", "**/*.fixture.ts"],
      rules: {
        "github/filenames-match-regex": [
          "error",
          "^[a-z0-9-]+(\\.blackbox)?\\.(test|fixture)$",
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
    {
      files: ["test/harness/**/*.ts"],
      rules: { "no-restricted-imports": "off" },
    },
    {
      files: ["test/**/*.blackbox.test.ts", "test/harness/*.test.ts"],
      rules: { "landmines/no-cold-start-in-test": "off" },
    },
    {
      files: [
        "src/cli/test/cli.test.ts",
        "src/commands/serve/test/serve.test.ts",
        "src/commands/setup/test/setup.test.ts",
        "src/core/proc/test/proc.test.ts",
        "src/ovnfs/test/hold-checkout.test.ts",
        "src/tern/test/tern.test.ts",
        "test/harness/tools.ts",
      ],
      rules: { "landmines/no-test-doubles": "off" },
    },
    {
      files: ["src/commands/**/plan.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [
              { message: PURE_PLAN, name: "node:fs" },
              { message: PURE_PLAN, name: "node:child_process" },
              {
                importNames: ["detach", "must", "run", "tool"],
                message: PURE_PLAN,
                name: "@/core/proc/proc.ts",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["**/*.ts"],
      rules: { "jsdoc/require-param": "off", "jsdoc/require-returns": "off" },
    },
  ],
  plugins: [...(core.plugins ?? []), "vitest"],
  rules: {
    complexity: ["error", 15],
    "landmines/no-cold-start-in-test": [
      "error",
      {
        allow: {
          "src/commands/remove/test/remove-trash.test.ts": 2,
          "src/commands/warm/test/warm.test.ts": 1,
          "src/git/test/worktrees.test.ts": 2,
        },
      },
    ],
    "max-lines": [
      "error",
      { max: 500, skipBlankLines: true, skipComments: true },
    ],
    "sonarjs/cognitive-complexity": ["error", 15],
    "typescript/no-unsafe-type-assertion": "off",
    "vite-plus/prefer-vite-plus-imports": "error",
  },
  settings: jsPluginSettings,
});
