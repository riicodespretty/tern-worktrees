import path from "node:path";

import {
  git,
  managedPath,
  ompLog,
  ovnfsLog,
  prepareRepos,
  tempDir,
  ternLog,
  tmpRepo,
  useOmp,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import {
  checkoutPath,
  localBranches,
  openWithOvnfs,
  ovnfsNews,
  setUpCheckout,
  writeOptions,
} from "@/commands/create/test/create-checkout.test-utils.ts";
import { rejection } from "@/core/proc/test/proc.test-utils.ts";

let repo: RepoFixture;

describe("create command with ovnfs", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpCheckout());
  });

  describe("reuse and refusals", () => {
    it("reuses the checkout of the branch, also from a folder in the checkout", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);

      const reused = {
        carried: [],
        kind: "checkout",
        owner: "tern",
        path: checkoutPath("feature-x"),
        repo: repo.dir,
        setup: null,
        status: "reused",
      };

      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject(reused);
      await expect(
        run([
          "--repo",
          checkoutPath("feature-x"),
          "--branch",
          "feature/x",
          "--no-tab",
        ])
      ).resolves.toMatchObject(reused);
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("reuses a managed checkout of another name whose HEAD is on the branch", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      await openWithOvnfs(repo.dir, "aoyama-mine", "HEAD");
      await git(
        checkoutPath("mine"),
        "switch",
        "--quiet",
        "--track",
        "-c",
        "feature/x",
        "origin/feature/x"
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        carried: [],
        kind: "checkout",
        path: checkoutPath("mine"),
        status: "reused",
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("refuses --new for a branch that a checkout holds or that origin has, before ovnfs opens one", async () => {
      await run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/y",
        "--new",
        "--no-tab",
      ]);
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/y already exists",
      });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/x already exists",
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("refuses a branch whose checkout name a checkout of another branch holds", async () => {
      await repo.pushBranch("feature-x");
      await run(["--repo", repo.dir, "--branch", "feature-x", "--no-tab"]);

      const error = await rejection(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      );

      expect(error).toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-x") },
        message: `${checkoutPath("feature-x")} exists and is not the worktree of feature/x`,
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("refuses a branch whose checkout name a checkout of another folder holds", async () => {
      const other = await tmpRepo("other");
      await openWithOvnfs(other.dir, "aoyama-feature-x", "HEAD");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-x") },
      });
      expect(ovnfsNews()).toStrictEqual([
        `new ${other.dir} --name aoyama-feature-x --rev HEAD`,
      ]);
    });

    it("reports an ovnfs failure with the message of ovnfs", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      const before = await localBranches();
      vi.stubEnv("FAKE_OVNFS_FAIL", "new");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: new failed",
      });
      await expect(localBranches()).resolves.toBe(before);
      vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
      await expect(
        run(["--repo", repo.dir, "--branch", "main", "--no-tab"])
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: ls failed",
      });
    });
  });

  describe("other worktree types", () => {
    it('makes a linked worktree and starts no ovnfs process with "checkout": "linked"', async () => {
      writeOptions({ checkout: "linked" });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "linked",
        path: managedPath("feature-x"),
        status: "created",
      });
      expect(ovnfsLog()).toStrictEqual([]);
    });

    it("opens a checkout, not an omp worktree, in omp clone mode", async () => {
      useOmp({ base: tempDir("omp-wt"), clone: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "checkout",
        path: checkoutPath("feature-x"),
      });
      expect(
        ompLog().filter((line) => line.startsWith("worktree add"))
      ).toStrictEqual([]);
    });

    it("keeps a branch that a linked worktree or the main checkout holds where it is", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--track",
        "-b",
        "feature/x",
        path.join(tempDir("elsewhere"), "x"),
        "origin/feature/x"
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({ code: "worktree_exists_elsewhere" });
      await expect(
        run(["--repo", repo.dir, "--branch", "main", "--no-tab"])
      ).resolves.toMatchObject({ kind: null, owner: "main", path: repo.dir });
      expect(ovnfsNews()).toStrictEqual([]);
    });

    it("relocates a linked worktree into the worktree root as a linked worktree, not as a checkout", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--track",
        "-b",
        "feature/x",
        path.join(tempDir("elsewhere"), "x"),
        "origin/feature/x"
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
        kind: "linked",
        owner: "tern",
        path: managedPath("feature-x"),
        status: "relocated",
      });
      expect(ovnfsNews()).toStrictEqual([]);
    });

    it("opens the tab of a new checkout in the session that shows another checkout of the repository", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      writeTernLs({ work: [checkoutPath("feature-x")] });
      await run(["--repo", repo.dir, "--branch", "feature/z", "--new"]);
      expect(ternLog()).toContain(
        `new tab work --cwd ${checkoutPath("feature-z")} --json`
      );
    });
  });
});
