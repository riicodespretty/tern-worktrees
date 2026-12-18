import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  contract,
  headName,
  ghPrView,
  git,
  managedPath,
  ovnfsLog,
  tempDir,
  ternLog,
  tmpRepo,
  useGithubOrigin,
  useOvnfs,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/create/create.ts";
import { rejection } from "@/core/test/proc.test-utils.ts";

/**
 * The `worktree` lines of `git worktree list --porcelain` in `dir`.
 *
 * @param dir - The folder of the repository that git lists the worktrees of.
 * @returns The lines of the listing that start with `worktree `, one line for each worktree.
 */
const worktreeLines = async (dir: string): Promise<string[]> => {
  const listing = await git(dir, "worktree", "list", "--porcelain");

  return listing.split("\n").filter((line) => line.startsWith("worktree "));
};

let sandbox: Sandbox;
let repo: RepoFixture;

describe("create command", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
  });

  describe("the branch of the main checkout", () => {
    it.each([[[]], [["--relocate"]]])(
      "opens the main checkout where it is and focuses its tab, with %j",
      async (extra) => {
        writeTernLs({ work: [repo.dir] });
        await expect(
          cliJson(["create", "--repo", repo.dir, "--branch", "main", ...extra])
        ).resolves.toStrictEqual(
          contract("create-main-checkout", { repo: repo.dir })
        );
        expect(ternLog()).toStrictEqual(["ls --json", "focus 1 --json"]);
        await expect(headName(repo.dir)).resolves.toBe("main");
        await expect(
          git(repo.dir, "worktree", "list", "--porcelain")
        ).resolves.not.toContain(sandbox.wtHome);
      }
    );

    it("opens a tab for the main checkout when no tab shows it, and none with --no-tab", async () => {
      writeTernLs({});
      await expect(
        run(["--repo", repo.dir, "--branch", "main", "--no-tab"])
      ).resolves.toMatchObject({ owner: "main", path: repo.dir, tab: null });
      expect(ternLog()).toStrictEqual([]);
      await expect(
        run(["--repo", repo.dir, "--branch", "main"])
      ).resolves.toMatchObject({
        owner: "main",
        path: repo.dir,
        tab: { block: 42, opened: true, session: "aoyama" },
      });
      expect(ternLog()).toStrictEqual([
        "ls --json",
        `new session aoyama --cwd ${repo.dir} --json`,
        "rename 42 main --json",
      ]);
    });

    it("opens the main checkout where it is for a same-repo pull request of its branch", async () => {
      await useGithubOrigin();
      ghPrView();
      await git(repo.dir, "switch", "--quiet", "-c", "feature/x");
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).resolves.toStrictEqual({
        branch: "feature/x",
        carried: [],
        kind: null,
        owner: "main",
        path: repo.dir,
        repo: repo.dir,
        setup: null,
        status: "reused",
        tab: null,
        warnings: [],
      });
      expect(existsSync(managedPath("feature-x"))).toBeFalsy();
    });
  });

  describe("a main checkout that keeps its git folder elsewhere", () => {
    let ext: string;
    let gitFolder: string;

    beforeEach(async () => {
      ext = path.join(tempDir("ext"), "aoyama");
      gitFolder = path.join(tempDir("meta"), "aoyama.git");
      await git(
        repo.dir,
        "clone",
        "--quiet",
        "--separate-git-dir",
        gitFolder,
        repo.origin,
        ext
      );
    });

    it("opens the branch of the main checkout where it is", async () => {
      await expect(
        run(["--repo", ext, "--branch", "main", "--no-tab"])
      ).resolves.toMatchObject({
        owner: "main",
        path: ext,
        repo: ext,
        status: "reused",
      });
    });

    it("refuses a new linked worktree with not_managed and adds none", async () => {
      const error = await rejection(
        run(["--repo", ext, "--branch", "feature/x", "--no-tab"])
      );

      expect(error).toMatchObject({
        code: "not_managed",
        message: `${ext} keeps its git folder at ${gitFolder}, so tern-wt could not find a linked worktree of it again`,
      });
      await expect(worktreeLines(ext)).resolves.toHaveLength(1);
      expect(existsSync(managedPath("feature-x"))).toBeFalsy();
    });

    it("refuses to relocate a linked worktree with not_managed and leaves it where it is", async () => {
      const old = path.join(tempDir("old"), "feature-x");
      await git(ext, "worktree", "add", "--quiet", old, "feature/x");

      const error = await rejection(
        run(["--repo", ext, "--branch", "feature/x", "--relocate", "--no-tab"])
      );

      expect(error.code).toBe("not_managed");
      expect(existsSync(old)).toBeTruthy();
      await expect(worktreeLines(ext)).resolves.toHaveLength(2);
      expect(existsSync(managedPath("feature-x"))).toBeFalsy();
    });

    it('refuses a linked worktree of a folder in a --separate-git-dir repository laid out like an ovnfs checkout with "checkout": "linked", and starts no ovnfs process', async () => {
      useOvnfs();
      writeFileSync(
        path.join(sandbox.pluginData, "config.json"),
        JSON.stringify({ checkout: "linked" })
      );
      const tmp = tempDir("ovnfs-state");
      const checkout = path.join(tmp, "checkouts", "app-x");
      mkdirSync(path.join(tmp, "state", "git"), { recursive: true });
      await git(
        tmp,
        "init",
        "--quiet",
        "--separate-git-dir",
        path.join(tmp, "state", "git", "app-x"),
        checkout
      );
      mkdirSync(path.join(checkout, "sub"));

      const error = await rejection(
        run([
          "--repo",
          path.join(checkout, "sub"),
          "--branch",
          "feature/x",
          "--no-tab",
        ])
      );

      expect(error.code).toBe("not_managed");
      expect(ovnfsLog()).toStrictEqual([]);
    });
  });
});
