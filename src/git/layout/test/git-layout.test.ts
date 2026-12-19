import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  git,
  logGitCalls,
  prepareRepos,
  readLog,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { checkoutAt, repoRoot } from "@/git/layout/layout.ts";

describe("the main checkout of a directory", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  it("finds a main checkout that keeps its git folder elsewhere, and gives null for its linked worktree and its git folder", async () => {
    const root = tempDir("separate-git");
    const checkout = path.join(root, "checkout");
    const sub = path.join(checkout, "sub");
    const linked = path.join(root, "linked");
    const metadata = path.join(root, "metadata");
    await git(
      root,
      "init",
      "--quiet",
      "--separate-git-dir",
      metadata,
      checkout
    );
    await git(checkout, "commit", "--quiet", "--allow-empty", "-m", "initial");
    mkdirSync(sub);
    await git(checkout, "worktree", "add", "--quiet", "-b", "side", linked);
    await expect(
      Promise.all([
        repoRoot(checkout),
        repoRoot(sub),
        repoRoot(linked),
        repoRoot(metadata),
      ])
    ).resolves.toStrictEqual([checkout, checkout, null, null]);
    await expect(
      Promise.all([
        checkoutAt(checkout),
        checkoutAt(sub),
        checkoutAt(linked),
        checkoutAt(metadata),
      ])
    ).resolves.toStrictEqual([
      { main: checkout, role: "main" },
      { main: checkout, role: "inside" },
      null,
      null,
    ]);
  });

  it("finds a main checkout whose external git folder has the name .git", async () => {
    const root = tempDir("separate-dot-git");
    const checkout = path.join(root, "checkout");
    mkdirSync(path.join(root, "store"));
    await git(
      root,
      "init",
      "--quiet",
      "--separate-git-dir",
      path.join(root, "store", ".git"),
      checkout
    );
    await expect(
      Promise.all([repoRoot(checkout), checkoutAt(checkout)])
    ).resolves.toStrictEqual([checkout, { main: checkout, role: "main" }]);
  });

  it("gives null in a bare repository named .git", async () => {
    const root = tempDir("bare");
    const bare = path.join(root, ".git");
    await git(root, "init", "--quiet", "--bare", bare);
    await expect(
      Promise.all([repoRoot(bare), checkoutAt(bare)])
    ).resolves.toStrictEqual([null, null]);
  });

  it("gives null in a submodule folder", async () => {
    const repo = await tmpRepo("aoyama");
    const other = await tmpRepo("sub");
    await git(
      repo.dir,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "--quiet",
      "add",
      other.dir,
      "sub"
    );
    const sub = path.join(repo.dir, "sub");
    await expect(
      Promise.all([repoRoot(sub), checkoutAt(sub)])
    ).resolves.toStrictEqual([null, null]);
  });

  it("finds the main checkout of a repository with its git folder at .git in one git call", async () => {
    const repo = await tmpRepo("aoyama");
    const log = await logGitCalls();
    await expect(repoRoot(repo.dir)).resolves.toBe(repo.dir);
    expect(readLog(log)).toHaveLength(1);
  });
});
