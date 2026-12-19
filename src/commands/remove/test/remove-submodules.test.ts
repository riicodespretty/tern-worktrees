import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  ALLOW_FILE_PROTOCOL,
  git,
  logGitCalls,
  managedPath,
  readLog,
  prepareSubmoduleRepo,
  submoduleRepo,
  subWorktree,
  tmpRepo,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/remove/remove.ts";

let sandbox: Sandbox;
let repo: RepoFixture;

describe("remove command with submodules", () => {
  beforeAll(prepareSubmoduleRepo);

  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama", "feature/x");
    writeTernLs({ work: [] });
  });

  it("removes a merged worktree whose submodule release tag is not on a remote branch", async () => {
    repo = await submoduleRepo();
    const dir = await subWorktree(repo);
    const sub = path.join(dir, "sub");
    await git(sub, "commit", "--quiet", "--allow-empty", "-m", "release");
    await git(sub, "tag", "v1");
    await git(sub, "push", "--quiet", "origin", "refs/tags/v1");
    await git(dir, "commit", "--quiet", "-am", "pin release");
    await git(repo.dir, "merge", "--quiet", "feature/s");
    await git(
      repo.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "update",
      "--init"
    );
    await git(repo.dir, "push", "--quiet", "origin", "main");
    const log = await logGitCalls();
    await expect(run([dir])).resolves.toMatchObject({
      branchDeleted: true,
      removed: dir,
    });
    expect(existsSync(dir)).toBeFalsy();
    expect(
      readLog(log)
        .filter((call) => call.startsWith(`-C ${sub} `))
        .join("\n")
    ).not.toMatch(/ls-remote|fetch/u);
  });

  it("keeps a worktree whose submodule commit has only a local tag", async () => {
    writeFileSync(
      path.join(sandbox.pluginData, "config.json"),
      JSON.stringify({ teardown: "worktree" })
    );
    repo = await submoduleRepo();
    const dir = await subWorktree(repo);
    const sub = path.join(dir, "sub");
    await git(sub, "switch", "--quiet", "-c", "local-work");
    await git(sub, "commit", "--quiet", "--allow-empty", "-m", "local only");
    await git(sub, "tag", "local-only");
    await git(sub, "switch", "--quiet", "--detach", "local-only");
    const commit = await git(sub, "rev-parse", "--short", "HEAD");
    await git(dir, "commit", "--quiet", "-am", "bump sub");
    const log = await logGitCalls();
    await expect(run([dir])).rejects.toMatchObject({
      code: "dirty_worktree",
      extra: { existing: dir, files: [`sub: unpushed ${commit.trim()}`] },
      message: `${dir} has work that removing it would lose`,
    });
    expect(readLog(log).join("\n")).not.toMatch(/remove --force/u);
    expect(existsSync(dir)).toBeTruthy();
  });

  it("keeps a worktree whose submodule folder that is not initialized holds a file", async () => {
    const vendor = await tmpRepo("vendor");
    await git(
      repo.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "add",
      vendor.origin,
      "vendor"
    );
    await git(repo.dir, "commit", "--quiet", "-m", "add vendor");
    await git(repo.dir, "push", "--quiet", "origin", "main");
    const dir = managedPath("feature-v");
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "feature/v",
      dir,
      "main"
    );
    const notes = path.join(dir, "vendor", "notes.md");
    writeFileSync(notes, "notes\n");
    const log = await logGitCalls();
    await expect(run([dir])).rejects.toMatchObject({
      code: "dirty_worktree",
      extra: { existing: dir, files: ["!! vendor/notes.md"] },
    });
    expect(existsSync(notes)).toBeTruthy();
    expect(readLog(log).join("\n")).not.toMatch(/worktree remove/u);
  });
});
