import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  contract,
  git,
  headName,
  ignoreGlobally,
  managedPath,
  prepareRepos,
  prepareSubmoduleRepo,
  tempDir,
  useOmp,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/create/create.ts";
import {
  allowFileProtocol,
  outsideWorktree,
  setUpRelocation,
  stagingDirs,
  submoduleWorktree,
  useSubmoduleBranch,
} from "@/commands/create/test/create-relocate.test-utils.ts";

let repo: RepoFixture;

describe("create command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpRelocation());
  });

  describe("relocation", () => {
    it.each([
      ["inside", () => path.join(managedPath("feature-x"), "inner")],
      ["above", () => path.dirname(managedPath("feature-x"))],
    ])(
      "does not reuse a worktree %s the target path",
      async (_place, where) => {
        await git(
          repo.dir,
          "worktree",
          "add",
          "--quiet",
          "--track",
          "-b",
          "feature/x",
          where(),
          "origin/feature/x"
        );
        await expect(
          run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
        ).rejects.toMatchObject({
          code: "worktree_exists_elsewhere",
          extra: { existing: where() },
        });
      }
    );

    it("rejects a worktree elsewhere without --relocate", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      await expect(
        cliJson([
          "create",
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--no-tab",
        ])
      ).resolves.toStrictEqual(
        contract("create-elsewhere", {
          branch: "feature/x",
          existing: old,
          target: managedPath("feature-x"),
        })
      );
    });

    it("moves a worktree into the root", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--relocate",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        carried: [],
        owner: "tern",
        status: "relocated",
        warnings: [],
      });
      expect(existsSync(old)).toBeFalsy();
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
    });

    it("moves a worktree elsewhere into the omp root", async () => {
      const base = tempDir("omp-wt");
      useOmp({ base, clone: true });

      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      const target = path.join(base, "aoyama", "feature-x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "worktree_exists_elsewhere",
        extra: { existing: old, target },
      });
      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--relocate",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        path: target,
        status: "relocated",
        warnings: [],
      });
      expect(existsSync(old)).toBeFalsy();
      await expect(headName(target)).resolves.toBe("feature/x");
    });

    it("unlocks a locked worktree before the move", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x",
        "--lock"
      );

      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--relocate",
          "--no-tab",
        ])
      ).resolves.toMatchObject({ status: "relocated", warnings: [] });
      expect(existsSync(old)).toBeFalsy();
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain("locked");
    });

    it("rejects a relocation onto an existing path and keeps the old worktree", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      mkdirSync(managedPath("feature-x"), { recursive: true });
      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--relocate",
          "--no-tab",
        ])
      ).rejects.toMatchObject({ code: "path_conflict" });
      await expect(headName(old)).resolves.toBe("feature/x");
    });

    it("rejects a dangling symbolic link at the target path", async () => {
      mkdirSync(path.dirname(managedPath("feature-x")), { recursive: true });
      symlinkSync(
        path.join(tempDir("gone"), "missing"),
        managedPath("feature-x")
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: managedPath("feature-x") },
      });
    });

    it("recreates a managed worktree whose dir is gone", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      rmSync(managedPath("feature-x"), { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
    });

    it("leaves the stale record of another branch alone", async () => {
      const unmounted = await outsideWorktree("main", "-b", "feature/b");
      rmSync(unmounted, { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      rmSync(managedPath("feature-x"), { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.toContain(`worktree ${unmounted}\n`);
    });

    it("creates the worktree when the one elsewhere is gone", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      rmSync(old, { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(old);
    });
  });

  describe("relocation of a worktree with an ignored nested repository", () => {
    beforeAll(prepareSubmoduleRepo);

    it("carries an ignored folder that holds a repository of its own as one folder", async () => {
      repo = await useSubmoduleBranch();
      allowFileProtocol();
      await ignoreGlobally("vendor-repo");
      const old = await submoduleWorktree();
      await git(old, "init", "--quiet", "vendor-repo");
      writeFileSync(path.join(old, "vendor-repo", "notes.md"), "notes\n");

      const result = await run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/s",
        "--relocate",
        "--no-tab",
      ]);

      const nested = path.join(managedPath("feature-s"), "vendor-repo");
      expect(result).toMatchObject({
        carried: ["vendor-repo/"],
        status: "relocated",
      });
      expect(readFileSync(path.join(nested, "notes.md"), "utf-8")).toBe(
        "notes\n"
      );
      expect(existsSync(path.join(nested, ".git", "HEAD"))).toBeTruthy();
      expect(stagingDirs()).toStrictEqual([]);
    });
  });
});
