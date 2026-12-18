import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  git,
  ignoreGlobally,
  managedPath,
  tmpRepo,
  useGithubOrigin,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";

let repo: RepoFixture;
let sandbox: Sandbox;

/**
 * Writes the options file with the teardown policy `worktree`, so no `gh` runs, and the `rebuildable` segments of `rebuildable`.
 *
 * @param rebuildable - The map from each GitHub repository name to the path segments that hold build output.
 */
const writeRebuildable = (rebuildable: Record<string, string[]>): void => {
  writeFileSync(
    path.join(sandbox.pluginData, "config.json"),
    JSON.stringify({ rebuildable, teardown: "worktree" })
  );
};

const addFeature = async (): Promise<string> => {
  const dir = managedPath("feature-x");
  mkdirSync(path.dirname(dir), { recursive: true });
  await git(
    repo.dir,
    "worktree",
    "add",
    "--quiet",
    "--track",
    "-b",
    "feature/x",
    dir,
    "origin/feature/x"
  );

  return dir;
};

/**
 * A managed worktree of `feature/x` with the ignored file `test-results/r.xml`.
 *
 * @returns The folder of the new worktree of `feature/x`.
 */
const addTestResults = async (): Promise<string> => {
  await ignoreGlobally("test-results");
  const dir = await addFeature();
  mkdirSync(path.join(dir, "test-results"));
  writeFileSync(path.join(dir, "test-results", "r.xml"), "<testsuite/>\n");

  return dir;
};

describe("remove command with rebuildable output", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
    writeTernLs({ work: [] });
  });

  it("removes Python and TypeScript tool caches without --force but still protects .env", async () => {
    await ignoreGlobally(
      ".pytest_cache",
      ".ruff_cache",
      ".mypy_cache",
      "__pycache__",
      ".venv",
      "*.tsbuildinfo",
      ".env"
    );
    const dir = await addFeature();

    const caches = [
      ".pytest_cache/v/cache",
      "pkg/.ruff_cache/entry",
      ".mypy_cache/module.json",
      "pkg/__pycache__/module.pyc",
      ".venv/lib/package.py",
      "pkg/tsconfig.tsbuildinfo",
    ];

    for (const file of caches) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), "cache\n");
    }

    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    await expect(cliJson(["remove", dir])).resolves.toMatchObject({
      error: { code: "dirty_worktree", hardToRebuild: [".env"] },
    });
    expect(readFileSync(path.join(dir, ".env"), "utf-8")).toBe("SECRET=1\n");
    rmSync(path.join(dir, ".env"));
    await expect(cliJson(["remove", dir])).resolves.toMatchObject({
      removed: dir,
    });
    expect(existsSync(dir)).toBeFalsy();
  });

  it("removes the files under a segment that the options file lists for the GitHub repository of origin", async () => {
    writeRebuildable({ "Virtusize/Aoyama": ["test-results"] });
    const dir = await addTestResults();
    await useGithubOrigin();
    await expect(cliJson(["remove", dir])).resolves.toMatchObject({
      removed: dir,
    });
    expect(existsSync(dir)).toBeFalsy();
  });

  it("keeps the files under a segment that the options file lists for a different repository", async () => {
    writeRebuildable({ "other/repo": ["test-results"] });
    const dir = await addTestResults();
    await useGithubOrigin();
    await expect(cliJson(["remove", dir])).resolves.toMatchObject({
      error: { code: "dirty_worktree", hardToRebuild: ["test-results/r.xml"] },
    });
    expect(existsSync(path.join(dir, "test-results", "r.xml"))).toBeTruthy();
  });

  it("keeps the files under a listed segment when origin is not on GitHub", async () => {
    writeRebuildable({ "virtusize/aoyama": ["test-results"] });
    const dir = await addTestResults();
    await expect(cliJson(["remove", dir])).resolves.toMatchObject({
      error: { code: "dirty_worktree", hardToRebuild: ["test-results/r.xml"] },
    });
    expect(existsSync(path.join(dir, "test-results", "r.xml"))).toBeTruthy();
  });
});
