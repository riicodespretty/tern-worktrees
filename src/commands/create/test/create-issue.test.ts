import {
  ghFixture,
  ghLog,
  git,
  gitShim,
  managedPath,
  prepareRepos,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import {
  setUpIssue,
  url,
  VIEW,
  view,
} from "@/commands/create/test/create-issue.test-utils.ts";
import { git as gitTool } from "@/git/git.ts";

let repo: RepoFixture;

describe("create --issue", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpIssue());
  });

  describe("from an issue", () => {
    it("suggests a branch and makes no branch, no worktree and no ternIssue setting", async () => {
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toStrictEqual({
        branch: "fix/342-fix-broken-picker",
        issue: { number: 342, title: "Fix the broken picker", url },
        repo: repo.dir,
        warnings: [],
      });
      await expect(
        git(repo.dir, "branch", "--list", "fix/342-*")
      ).resolves.toBe("");
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain("fix-342");
      await expect(
        gitTool.ok([
          "-C",
          repo.dir,
          "config",
          "--get-regexp",
          String.raw`\.ternIssue$`,
        ])
      ).resolves.toBeFalsy();
      expect(ghLog()).toStrictEqual([VIEW]);
    });

    it("makes the worktree of the issue branch and records ternIssue, with no write on GitHub", async () => {
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        issue: { number: 342, title: "Fix the broken picker", url },
        kind: "linked",
        status: "created",
        warnings: [],
      });
      await expect(
        git(
          repo.dir,
          "config",
          "--get",
          "branch.fix/342-fix-broken-picker.ternIssue"
        )
      ).resolves.toBe(`${url}\n`);
      expect(ghLog()).toStrictEqual([VIEW]);
    });

    it("names the branch fix/ for the Bug issue type", async () => {
      view({ issueType: { name: "Bug" }, labels: [] });
      await expect(
        run(["--issue", url, "--repo", repo.dir, "--no-tab"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker" });
    });

    it("reuses the same branch and worktree on a second run", async () => {
      await run(["--repo", repo.dir, "--issue", url, "--no-tab"]);
      await expect(
        run(["--repo", repo.dir, "--issue", `${url}?tab=comments`, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        path: managedPath("fix-342-fix-broken-picker"),
        status: "reused",
      });
    });

    it("takes an issue number with --repo and a --branch name", async () => {
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          "#342",
          "--branch",
          "custom/name",
          "--no-tab",
        ])
      ).resolves.toMatchObject({ branch: "custom/name", status: "created" });
    });

    it("reuses a local branch of the issue with a different title", async () => {
      await git(repo.dir, "branch", "feat/342-old-title");
      await expect(
        run(["--repo", repo.dir, "--issue", "342", "--no-tab"])
      ).resolves.toMatchObject({ branch: "feat/342-old-title" });
    });

    it("prefers the branch whose ternIssue names the issue to an earlier branch without ternIssue", async () => {
      await git(repo.dir, "branch", "fix/342-mine");
      await git(repo.dir, "config", "branch.fix/342-mine.ternIssue", url);
      await git(repo.dir, "branch", "feat/342-colleague");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-mine" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({ branch: "fix/342-mine", status: "created" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-mine",
        path: managedPath("fix-342-mine"),
        status: "reused",
      });
    });

    it("reuses a --branch that exists", async () => {
      await git(repo.dir, "branch", "custom/existing");
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          url,
          "--branch",
          "custom/existing",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        branch: "custom/existing",
        status: "created",
      });
      await expect(
        git(repo.dir, "config", "--get", "branch.custom/existing.ternIssue")
      ).resolves.toBe(`${url}\n`);
    });

    it("reuses an issue branch that exists only on origin", async () => {
      await repo.pushBranch("feat/342-remote-title");
      await git(repo.dir, "fetch", "origin");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "feat/342-remote-title",
        status: "created",
      });
      await expect(
        git(repo.dir, "config", "--get", "branch.feat/342-remote-title.merge")
      ).resolves.toBe("refs/heads/feat/342-remote-title\n");
    });

    it("reuses an issue branch pushed to origin before its first local fetch", async () => {
      await git(repo.origin, "branch", "feat/342-newly-published", "main");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "feat/342-newly-published",
        status: "created",
      });
      await expect(
        git(
          repo.dir,
          "config",
          "--get",
          "branch.feat/342-newly-published.merge"
        )
      ).resolves.toBe("refs/heads/feat/342-newly-published\n");
    });

    it("reuses the issue branch when the letter case of the repository URL changes", async () => {
      await run(["--repo", repo.dir, "--issue", url, "--no-tab"]);
      ghFixture(
        [
          "issue",
          "view",
          "342",
          "--repo",
          "Virtusize/Aoyama",
          "--json",
          "number,title,labels,issueType,state",
        ],
        JSON.stringify({
          issueType: null,
          labels: [{ name: "BUG" }],
          number: 342,
          state: "OPEN",
          title: "Fix the broken picker",
        })
      );
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          "https://github.com/Virtusize/Aoyama/issues/342",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        path: managedPath("fix-342-fix-broken-picker"),
        status: "reused",
      });
    });

    it("reuses a --branch that exists only on origin", async () => {
      await repo.pushBranch("custom/remote");
      await git(repo.dir, "fetch", "origin");
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          url,
          "--branch",
          "custom/remote",
          "--no-tab",
        ])
      ).resolves.toMatchObject({ branch: "custom/remote", status: "created" });
    });

    it("reuses a branch with no words on the next run", async () => {
      view({ title: "the and !!!" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({ branch: "fix/342", status: "created" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342",
        path: managedPath("fix-342"),
        status: "reused",
      });
    });

    it("does not reuse the branch of an issue with a longer number", async () => {
      await git(repo.dir, "branch", "fix/3420-unrelated");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker" });
    });

    it("warns for a closed issue in a suggestion and in create", async () => {
      view({ state: "CLOSED" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ warnings: [`issue closed: ${url}`] });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({ warnings: [`issue closed: ${url}`] });
    });
  });

  describe("ternIssue settings", () => {
    it("fails with git_failed when git cannot read the ternIssue of a related branch", async () => {
      await git(repo.dir, "branch", "feat/342-old");
      await gitShim(
        'if [ "$3 $4" = "config --get" ]; then echo "fatal: bad config line 1" >&2; exit 3; fi'
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).rejects.toMatchObject({
        code: "git_failed",
        message: "fatal: bad config line 1",
      });
    });
  });
});
