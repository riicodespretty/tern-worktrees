import path from "node:path";

import { defineConfig } from "vite-plus";

const envSet = (name: string) => {
  const value = process.env[name];

  return value !== undefined && value !== "";
};

const reporters = () => {
  if (envSet("STRYKER_MUTATOR_WORKER")) {
    return ["dot"];
  }

  if (envSet("GITHUB_ACTIONS")) {
    return ["default", "github-actions"];
  }

  return ["default"];
};

const project = (
  name: string,
  include: string[],
  setupFiles: string[] = []
) => ({
  extends: true,
  test: { environment: "node", include, name, setupFiles },
});

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@test": path.resolve(import.meta.dirname, "test"),
    },
  },
  test: {
    coverage: {
      exclude: ["src/bin.ts", "src/**/test/**"],
      ignoreClassMethods: ["constructor"],
      include: ["src/**/*.ts"],
      provider: "v8",
      reportOnFailure: true,
      reporter: ["text", "json-summary", "json"],
      thresholds: {
        branches: 100,
        functions: 100,
        lines: 100,
        statements: 100,
      },
    },
    globalSetup: ["test/harness/global-setup.ts"],
    projects: [
      project(
        "whitebox",
        ["src/**/test/**/*.test.ts", "test/harness/*.test.ts"],
        ["test/harness/tools.ts"]
      ),
      ...(envSet("STRYKER_MUTATOR_WORKER")
        ? []
        : [
            project("blackbox", ["test/*.blackbox.test.ts"]),
            project("repo", ["test/ci/*.test.ts"]),
          ]),
    ],
    reporters: reporters(),
  },
});
