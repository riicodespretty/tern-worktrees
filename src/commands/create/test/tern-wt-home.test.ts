import { existsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  ghFixture,
  git,
  ompLog,
  tempDir,
  tmpRepo,
  useOmp,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run as clone } from "@/commands/clone/clone.ts";
import { run as create } from "@/commands/create/create.ts";

let sandbox: Sandbox;
let repo: RepoFixture;
let home: string;

/**
 * The permission bits of `dir` in octal, as `ls -l` counts them.
 *
 * @param dir - The path of the folder to check.
 * @returns The last three octal digits of the mode of `dir`, for example `700`.
 */
const modeOf = (dir: string): string =>
  statSync(dir).mode.toString(8).slice(-3);

/**
 * The managed worktree path of `feature/x` in the tern-wt folder of the test.
 *
 * @returns The path `worktrees/aoyama/feature-x` in the tern-wt folder of the test.
 */
const target = (): string =>
  path.join(home, "worktrees", "aoyama", "feature-x");

describe("a missing tern-wt folder", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    home = path.join(tempDir("home"), "missing", "tern-wt");
    vi.stubEnv("TERN_WT_HOME", home);
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
  });

  it("gets mode 700 from create of a linked worktree", async () => {
    await expect(
      create(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
    ).resolves.toMatchObject({
      kind: "linked",
      path: target(),
      status: "created",
    });
    expect(modeOf(home)).toBe("700");
    expect(existsSync(path.join(target(), ".git"))).toBeTruthy();
  });

  it("gets mode 700 from create in omp clone mode", async () => {
    useOmp({ clone: true });
    vi.stubEnv("TERN_WT_HOME", home);
    await expect(
      create(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
    ).resolves.toMatchObject({ path: target(), status: "created" });
    expect(modeOf(home)).toBe("700");
    expect(
      ompLog().filter((line) => line.startsWith("worktree add"))
    ).toHaveLength(1);
  });

  it("gets mode 700 from a Relocate into it", async () => {
    const old = path.join(tempDir("orca"), "wt");
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "--track",
      "-b",
      "feature/x",
      old,
      "origin/feature/x"
    );
    await expect(
      create([
        "--repo",
        repo.dir,
        "--branch",
        "feature/x",
        "--relocate",
        "--no-tab",
      ])
    ).resolves.toMatchObject({ path: target(), status: "relocated" });
    expect(modeOf(home)).toBe("700");
    expect(existsSync(old)).toBeFalsy();
  });

  it("gets mode 700 from a clone into a clone root in it", async () => {
    const cloneRoot = path.join(home, "clones");
    writeFileSync(
      path.join(sandbox.pluginData, "config.json"),
      JSON.stringify({ cloneRoot })
    );
    const dest = path.join(cloneRoot, "me", "x");
    ghFixture(["repo", "clone", "me/x", dest], "");
    await expect(clone(["me/x"])).resolves.toStrictEqual({
      cloned: true,
      root: dest,
    });
    expect(modeOf(home)).toBe("700");
  });
});
