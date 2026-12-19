import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";

import {
  git,
  prepareRepos,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  checkoutAt,
  repoRoot,
  requireCheckoutAt,
  requireRepoRoot,
} from "@/git/layout/layout.ts";

describe("git helpers", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  describe(repoRoot, () => {
    it("gives the main checkout from the top, a subdir and a linked worktree", async () => {
      const repo = await tmpRepo();
      mkdirSync(path.join(repo.dir, "sub"));
      const linked = path.join(tempDir("wt"), "linked");
      await git(repo.dir, "worktree", "add", "--quiet", "-b", "side", linked);
      await expect(
        Promise.all([
          repoRoot(repo.dir),
          repoRoot(path.join(repo.dir, "sub")),
          repoRoot(linked),
        ])
      ).resolves.toStrictEqual([repo.dir, repo.dir, repo.dir]);
    });

    it("gives null outside a repo and in a bare repo", async () => {
      const repo = await tmpRepo();
      await expect(
        Promise.all([
          repoRoot(tempDir("plain")),
          repoRoot("/nonexistent/dir"),
          repoRoot(repo.origin),
        ])
      ).resolves.toStrictEqual([null, null, null]);
    });
  });

  describe(requireRepoRoot, () => {
    it("gives the main checkout", async () => {
      const repo = await tmpRepo();
      await expect(requireRepoRoot(repo.dir)).resolves.toBe(repo.dir);
    });

    it("throws not_a_repo outside a repo", async () => {
      const plain = tempDir("plain");
      await expect(requireRepoRoot(plain)).rejects.toMatchObject({
        code: "not_a_repo",
        message: `${plain} is not in a git repository`,
      });
    });
  });

  describe(checkoutAt, () => {
    it('gives "main" at the top of the main checkout, and "inside" in a subdirectory and in .git', async () => {
      const repo = await tmpRepo();
      mkdirSync(path.join(repo.dir, "sub"));
      await expect(
        Promise.all([
          checkoutAt(repo.dir),
          checkoutAt(path.join(repo.dir, "sub")),
          checkoutAt(path.join(repo.dir, ".git")),
        ])
      ).resolves.toStrictEqual([
        { main: repo.dir, role: "main" },
        { main: repo.dir, role: "inside" },
        { main: repo.dir, role: "inside" },
      ]);
    });

    it('gives "linked" at the top of a linked worktree and through a symlink to it, and "inside" in a subdirectory', async () => {
      const repo = await tmpRepo();
      const linked = path.join(tempDir("wt"), "linked");
      await git(repo.dir, "worktree", "add", "--quiet", "-b", "side", linked);
      mkdirSync(path.join(linked, "sub"));
      const link = path.join(tempDir("links"), "link");
      symlinkSync(linked, link);
      await expect(
        Promise.all([
          checkoutAt(linked),
          checkoutAt(link),
          checkoutAt(path.join(linked, "sub")),
        ])
      ).resolves.toStrictEqual([
        { main: repo.dir, role: "linked" },
        { main: repo.dir, role: "linked" },
        { main: repo.dir, role: "inside" },
      ]);
    });

    it("gives null in a bare repository, a plain directory and a missing path", async () => {
      const repo = await tmpRepo();
      await expect(
        Promise.all([
          checkoutAt(repo.origin),
          checkoutAt(tempDir("plain")),
          checkoutAt("/nonexistent/dir"),
        ])
      ).resolves.toStrictEqual([null, null, null]);
    });
  });

  describe(requireCheckoutAt, () => {
    it("gives the checkout", async () => {
      const repo = await tmpRepo();
      await expect(requireCheckoutAt(repo.dir)).resolves.toStrictEqual({
        main: repo.dir,
        role: "main",
      });
    });

    it("throws not_a_repo outside a repo", async () => {
      const plain = tempDir("plain");
      await expect(requireCheckoutAt(plain)).rejects.toMatchObject({
        code: "not_a_repo",
        message: `${plain} is not in a git repository`,
      });
    });
  });
});
