import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  contract,
  FIXTURE_BIN,
  ghFixture,
  ghLog,
  ghPrView,
  git,
  headName,
  managedPath,
  prepareRepos,
  readLog,
  tempDir,
  ternLog,
  tmpRepo,
  useGithubOrigin,
  useSandbox,
  writeTernLs,
  writeTernLsRaw,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/create/create.ts";
import { git as gitTool } from "@/git/git.ts";

let sandbox: Sandbox;
let repo: RepoFixture;
let originShimDir: string;

describe("create command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama", "feature/x");
  });

  describe("arguments", () => {
    it.each([
      [["--branch", "feature/x"], "--repo is required"],
      [["--repo", "."], "pass one of --branch, --pr or --issue"],
      [
        ["--repo", ".", "--branch", "a", "--pr", "7"],
        "pass one of --branch, --pr or --issue",
      ],
      [["--repo", ".", "--pr", "7", "--new"], "--new does not apply to --pr"],
      [["--repo", ".", "--pr", "07"], "bad pull request number 07"],
      [["--repo", ".", "--pr", "x7"], "bad pull request number x7"],
      [["--repo", ".", "--pr", "7x"], "bad pull request number 7x"],
    ])("rejects %j", async (args, message) => {
      await expect(run(args)).rejects.toMatchObject({
        code: "bad_args",
        message,
      });
    });

    it("rejects unknown options and stray values", async () => {
      await expect(run(["--nope"])).rejects.toMatchObject({
        code: "ERR_PARSE_ARGS_UNKNOWN_OPTION",
      });
      await expect(run(["--nope"])).rejects.toThrow(/'--nope'/u);
      await expect(
        run(["--repo", repo.dir, "--branch", "a", "extra"])
      ).rejects.toMatchObject({ code: "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL" });
    });

    it("rejects a dir outside a repo", async () => {
      const plain = tempDir("plain");
      await expect(
        run(["--repo", plain, "--branch", "feature/x"])
      ).rejects.toMatchObject({
        code: "not_a_repo",
        message: `${plain} is not in a git repository`,
      });
    });
  });

  describe("branches", () => {
    it("creates a tracking worktree for a remote branch, then reuses it", async () => {
      const target = managedPath("feature-x");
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
        contract("create-created", {
          branch: "feature/x",
          repo: repo.dir,
          worktree: target,
        })
      );
      await expect(headName(target)).resolves.toBe("feature/x");
      await expect(
        git(target, "rev-parse", "--abbrev-ref", "feature/x@{upstream}")
      ).resolves.toBe("origin/feature/x\n");
      await expect(
        run(["--repo", target, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        owner: "tern",
        path: target,
        status: "reused",
        warnings: [],
      });
    });

    it("checks out an existing local branch", async () => {
      await git(repo.dir, "branch", "feature/local");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/local", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(headName(managedPath("feature-local"))).resolves.toBe(
        "feature/local"
      );

      const merge = await gitTool.run([
        "-C",
        repo.dir,
        "config",
        "--get",
        "branch.feature/local.merge",
      ]);

      expect(merge).toStrictEqual({ status: 1, stderr: "", stdout: "" });
    });

    it("fetches before the lookup", async () => {
      await git(repo.origin, "branch", "feature/late", "main");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/late", "--no-tab"])
      ).resolves.toMatchObject({ status: "created", warnings: [] });
    });

    it("prunes the tracking branches that origin deleted", async () => {
      await repo.pushBranch("gone");
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(repo.origin, "branch", "--quiet", "-D", "gone");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created", warnings: [] });
      await expect(
        git(
          repo.dir,
          "for-each-ref",
          "--format=%(refname)",
          "refs/remotes/origin/gone"
        )
      ).resolves.toBe("");
    });

    it("warns when the fetch fails and goes on", async () => {
      await git(
        repo.dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("gone"), "missing.git")
      );

      const result = await run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/x",
        "--no-tab",
      ]);

      expect(result).toMatchObject({ status: "created" });
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(
        /^fetch failed: fatal: .*missing\.git.*\S$/su
      );
    });

    it("rejects a branch that does not exist", async () => {
      await expect(
        run(["--repo", repo.dir, "--branch", "nope", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "no branch nope; pass --new to create it",
      });
      expect(existsSync(managedPath("nope"))).toBeFalsy();
    });

    it("rejects a target path that holds a plain dir", async () => {
      mkdirSync(managedPath("feature-x"), { recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: managedPath("feature-x") },
        message: `${managedPath("feature-x")} exists and is not the worktree of feature/x`,
      });
    });

    it("rejects a slug that collides with another branch", async () => {
      await repo.pushBranch("feature-x");
      await run(["--repo", repo.dir, "--branch", "feature-x", "--no-tab"]);
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({ code: "path_conflict" });
    });
  });

  describe("new branches", () => {
    it("creates a branch from the default branch of origin", async () => {
      await git(
        repo.dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "local only"
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).resolves.toMatchObject({ branch: "feature/y", status: "created" });
      const target = managedPath("feature-y");
      await expect(headName(target)).resolves.toBe("feature/y");
      await expect(git(target, "rev-parse", "HEAD")).resolves.toBe(
        await git(repo.dir, "rev-parse", "origin/main")
      );
    });

    it("rejects a branch that exists on origin or locally", async () => {
      await git(repo.dir, "branch", "feature/local");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/x already exists",
      });
      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/local",
          "--new",
          "--no-tab",
        ])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/local already exists",
      });
    });

    it("reports git refusing to add the worktree", async () => {
      writeFileSync(path.join(repo.dir, ".git", "worktrees"), "");

      const failure = run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/x",
        "--no-tab",
      ]);

      await expect(failure).rejects.toMatchObject({ code: "git_failed" });
      await expect(failure).rejects.toThrow(
        /could not create leading directories/u
      );
    });

    it("bases the branch on the current branch without origin and skips the fetch", async () => {
      await git(repo.dir, "remote", "remove", "origin");
      await git(
        repo.dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "local only"
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/z", "--new", "--no-tab"])
      ).resolves.toMatchObject({ status: "created", warnings: [] });
      await expect(
        git(managedPath("feature-z"), "rev-parse", "HEAD")
      ).resolves.toBe(await git(repo.dir, "rev-parse", "main"));
    });

    it.each([["bad..name"], ["-x"], ["HEAD"]])(
      "rejects the bad branch name %s and adds no worktree",
      async (name) => {
        await expect(
          run(["--repo", repo.dir, `--branch=${name}`, "--new", "--no-tab"])
        ).rejects.toMatchObject({
          code: "bad_args",
          message: `bad branch name ${name}`,
        });
        await expect(
          git(repo.dir, "worktree", "list", "--porcelain")
        ).resolves.not.toContain(sandbox.wtHome);
      }
    );

    it("rejects a flag-shaped ref instead of reading it as an option", async () => {
      await git(repo.dir, "update-ref", "refs/heads/--detach", "HEAD");
      await expect(
        run(["--repo", repo.dir, "--branch=--detach", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "bad branch name --detach",
      });
      expect(existsSync(managedPath("--detach"))).toBeFalsy();
    });

    it("rejects --new for a branch that already has a worktree", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/x already exists",
      });
      await expect(
        run(["--repo", repo.dir, "--branch", "main", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch main already exists",
      });
    });
  });

  describe("pull requests", () => {
    beforeEach(async () => {
      originShimDir = await useGithubOrigin();
    });

    it("creates the worktree of a same-repo pull request", async () => {
      ghPrView();
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).resolves.toMatchObject({
        branch: "feature/x",
        path: managedPath("feature-x"),
        status: "created",
      });
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
    });

    it("checks out a fork pull request as pr-<n>", async () => {
      ghPrView("feature/x", { fork: true });
      ghFixture(["pr", "checkout", "7", "--branch", "pr-7"], "");
      const shimDir = tempDir("gh-shim");
      const cwdLog = path.join(shimDir, "cwd.log");
      writeFileSync(
        path.join(shimDir, "gh"),
        `#!/bin/sh\npwd -P >> '${cwdLog}'\nexec '${path.join(FIXTURE_BIN, "gh")}' "$@"\n`,
        { mode: 0o755 }
      );
      vi.stubEnv("PATH", `${shimDir}:${process.env.PATH ?? ""}`);
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).resolves.toMatchObject({
        branch: "pr-7",
        path: managedPath("pr-7"),
        status: "created",
        warnings: [],
      });
      expect(ghLog()).toContain("pr checkout 7 --branch pr-7");
      expect(readLog(cwdLog).at(-1)).toBe(managedPath("pr-7"));
      await expect(git(managedPath("pr-7"), "rev-parse", "HEAD")).resolves.toBe(
        await git(repo.dir, "rev-parse", "origin/main")
      );
    });

    it("applies the lookup rules to an existing pr-<n> worktree", async () => {
      ghPrView("feature/x", { fork: true });
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "pr-7",
        managedPath("pr-7")
      );
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).resolves.toMatchObject({ branch: "pr-7", status: "reused" });
      expect(ghLog()).not.toContain("pr checkout 7 --branch pr-7");
    });

    it("reports a gh failure and removes the worktree of a failed fork checkout", async () => {
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).rejects.toMatchObject({
        code: "gh_failed",
        message: "fake gh: no fixture",
      });
      ghPrView("feature/x", { fork: true });
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).rejects.toMatchObject({ code: "gh_failed" });
      expect(existsSync(managedPath("pr-7"))).toBeFalsy();
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(managedPath("pr-7"));
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).rejects.toMatchObject({
        code: "gh_failed",
        message: "fake gh: no fixture",
      });
    });

    it("needs a GitHub origin", async () => {
      vi.stubEnv(
        "PATH",
        process.env.PATH?.split(":")
          .filter((dir) => dir !== originShimDir)
          .join(":")
      );
      await expect(
        run(["--repo", repo.dir, "--pr", "123", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "--pr needs a GitHub origin",
      });
    });
  });

  describe("tabs", () => {
    it("opens a tab in the session of the repo", async () => {
      writeTernLs({ other: [tempDir("plain")], work: [repo.dir] });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x"])
      ).resolves.toMatchObject({
        tab: { block: 42, opened: true, session: "work" },
        warnings: [],
      });
      expect(ternLog()).toStrictEqual([
        "ls --json",
        `new tab work --cwd ${managedPath("feature-x")} --json`,
        "rename 42 feature/x --json",
      ]);
    });

    it("opens a session named after the repo", async () => {
      writeTernLs({});
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x"])
      ).resolves.toMatchObject({
        tab: { block: 42, opened: true, session: "aoyama" },
      });
      expect(ternLog()).toStrictEqual([
        "ls --json",
        `new session aoyama --cwd ${managedPath("feature-x")} --json`,
        "rename 42 feature/x --json",
      ]);
    });

    it("focuses the tab that already shows the worktree", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      writeTernLs({
        work: [repo.dir, path.join(managedPath("feature-x"), "src")],
      });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x"])
      ).resolves.toMatchObject({
        status: "reused",
        tab: { block: 2, opened: false, session: "work" },
      });
      expect(ternLog()).toStrictEqual(["ls --json", "focus 2 --json"]);
    });

    it("keeps the worktree when Tern fails", async () => {
      writeTernLs({});
      vi.stubEnv("FAKE_TERN_FAIL", "new");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x"])
      ).resolves.toMatchObject({
        status: "created",
        tab: null,
        warnings: ["tab not opened: fake tern: new failed"],
      });
      expect(existsSync(managedPath("feature-x"))).toBeTruthy();
    });

    it("passes on other errors", async () => {
      writeTernLsRaw("{");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x"])
      ).rejects.toBeInstanceOf(SyntaxError);
    });
  });
});
