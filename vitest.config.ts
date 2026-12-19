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

const whitebox = {
  extends: true,
  test: {
    environment: "node",
    include: ["src/**/test/**/*.test.ts"],
    name: "whitebox",
  },
};

const blackbox = {
  extends: true,
  test: {
    environment: "node",
    include: ["test/*.blackbox.test.ts"],
    name: "blackbox",
  },
};

const repo = {
  extends: true,
  test: {
    environment: "node",
    include: ["test/ci/*.test.ts"],
    name: "repo",
  },
};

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
    projects: [
      whitebox,
      ...(envSet("STRYKER_MUTATOR_WORKER") ? [] : [blackbox, repo]),
    ],
    reporters: reporters(),
  },
});
