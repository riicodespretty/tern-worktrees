import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import {
  contract,
  ghDefaultBranchFixture,
  ghFixture,
  git,
  logGitCalls,
  managedPath,
  prepareRepos,
  readLog,
  tempDir,
  ternLog,
  useGithubOrigin,
  writeTernLs,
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
import { run } from "@/commands/remove/remove.ts";
import {
  addFeature,
  addManaged,
  setTeardown,
  setUpRemoval,
} from "@/commands/remove/test/remove.test-utils.ts";
import { git as gitTool } from "@/git/git.ts";

let sandbox: Sandbox;
let repo: RepoFixture;

const hasBranch = async (branch: string) =>
  await gitTool.ok([
    "-C",
    repo.dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]);

const addUnmerged = async () => {
  const dir = await addFeature();
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", "wip");

  return dir;
};

const fakeMergedPrs = (headRefOids: string[]) => {
  ghFixture(
    [
      "pr",
      "list",
      "--repo",
      "virtusize/aoyama",
      "--head=feature/x",
      "--state",
      "merged",
      "--json",
      "headRefOid",
    ],
    JSON.stringify(headRefOids.map((headRefOid) => ({ headRefOid })))
  );
};

describe("remove command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo, sandbox } = await setUpRemoval());
  });

  describe("arguments", () => {
    it.each([[[]], [["a", "b"]]])("rejects %j", async (args) => {
      await expect(run(args)).rejects.toMatchObject({
        code: "bad_args",
        message: "remove needs one <path>",
      });
    });

    it("rejects unknown options", async () => {
      await expect(run(["--nope", "x"])).rejects.toMatchObject({
        code: "ERR_PARSE_ARGS_UNKNOWN_OPTION",
      });
      await expect(run(["--nope", "x"])).rejects.toThrow(/'--nope'/u);
    });

    it("rejects a path outside the worktree root", async () => {
      const outside = path.join(tempDir("outside"), "x");
      await expect(run([outside])).rejects.toMatchObject({
        code: "not_managed",
        message: `${outside} is not under ${path.join(sandbox.wtHome, "worktrees")}`,
      });
    });

    it("rejects a dir under the root that is not in a repo", async () => {
      const plain = managedPath("plain");
      mkdirSync(plain, { recursive: true });
      await expect(run([plain])).rejects.toMatchObject({
        code: "not_a_repo",
        message: `${plain} is not in a git repository`,
      });
    });

    it("rejects a path under the root that does not exist", async () => {
      const missing = managedPath("missing");
      await expect(run([missing])).rejects.toMatchObject({
        code: "not_a_repo",
        message: `${missing} is not in a git repository`,
      });
    });

    it("rejects a dir inside a worktree", async () => {
      const dir = await addFeature();
      const inner = path.join(dir, "src");
      mkdirSync(inner);
      await expect(run([inner, "--force"])).rejects.toMatchObject({
        code: "not_managed",
        message: `${inner} is not the top directory of a linked worktree of ${repo.dir}`,
      });
      expect(existsSync(inner)).toBeTruthy();
    });

    it("rejects a main checkout under the root", async () => {
      const clone = managedPath("clone");
      await git(repo.dir, "clone", "--quiet", repo.origin, clone);
      await expect(run([clone, "--force"])).rejects.toMatchObject({
        code: "not_managed",
        message: `${clone} is not the top directory of a linked worktree of ${clone}`,
      });
      expect(existsSync(clone)).toBeTruthy();
    });

    it("fails on an invalid options file before it removes anything", async () => {
      const dir = await addFeature();
      setTeardown("all");
      await expect(run([dir])).rejects.toMatchObject({
        code: "config_invalid",
      });
      expect(existsSync(dir)).toBeTruthy();
    });
  });

  describe("teardown policy", () => {
    it("deletes a branch that origin/main holds, and closes the tabs in the worktree", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [repo.dir, dir, path.join(dir, "src")] });
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-deleted", { repo: repo.dir, worktree: dir })
      );
      expect(existsSync(dir)).toBeFalsy();
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
      expect(ternLog().toSorted()).toStrictEqual([
        "close 2 --json",
        "close 3 --json",
        "ls --json",
        "process 2 --json",
        "process 3 --json",
      ]);
    });

    it("keeps an unmerged branch", async () => {
      const dir = await addUnmerged();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: ["kept local branch feature/x: not merged"],
      });
      expect(existsSync(dir)).toBeFalsy();
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
    });

    it("warns when the fetch fails and still checks origin/main", async () => {
      const dir = await addFeature();
      await git(
        repo.dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("gone"), "missing.git")
      );
      const result = await run([dir]);
      expect(result.branchDeleted).toBeTruthy();
      expect(result.branchKept).toBeNull();
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(
        /^fetch failed: fatal: .*missing\.git.*\S$/su
      );
    });

    it("fetches without pruning the tracking branches that origin deleted", async () => {
      const dir = await addFeature();
      await repo.pushBranch("gone");
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(repo.origin, "branch", "--quiet", "-D", "gone");
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: true,
        branchKept: null,
        warnings: [],
      });
      await expect(
        git(
          repo.dir,
          "for-each-ref",
          "--format=%(refname)",
          "refs/remotes/origin/gone"
        )
      ).resolves.toBe("refs/remotes/origin/gone\n");
    });

    it("deletes a squash-merged branch whose tip a merged pull request holds", async () => {
      await useGithubOrigin();
      const dir = await addUnmerged();
      const tip = await git(dir, "rev-parse", "HEAD");
      fakeMergedPrs(["0000000000000000000000000000000000000000", tip.trim()]);
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: true,
        branchKept: null,
        warnings: [],
      });
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
    });

    it("keeps a branch with commits after its merged pull request", async () => {
      await useGithubOrigin();
      const dir = await addUnmerged();
      const merged = await git(dir, "rev-parse", "HEAD");
      fakeMergedPrs([merged.trim()]);
      await git(
        dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "follow-up after the merge"
      );
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: ["kept local branch feature/x: not merged"],
      });
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
    });

    it("keeps a branch without a merged pull request", async () => {
      await useGithubOrigin();
      fakeMergedPrs([]);
      const dir = await addUnmerged();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: ["kept local branch feature/x: not merged"],
      });
    });

    it("deletes a branch that shares its name with a tag", async () => {
      setTeardown("worktree+branch");
      await git(repo.dir, "tag", "v1", "main");
      const dir = managedPath("v1");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "v1",
        dir,
        "main"
      );
      await expect(run([dir])).resolves.toMatchObject({
        branch: "v1",
        branchDeleted: true,
        branchKept: null,
        warnings: [],
      });
      await expect(hasBranch("v1")).resolves.toBeFalsy();
    });

    it("keeps the branch when gh fails, and gives the kept branch first", async () => {
      await useGithubOrigin();
      const dir = await addUnmerged();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [
          "kept local branch feature/x: not merged",
          "merged PR check failed: fake gh: no fixture",
        ],
      });
    });

    it("keeps the branch when the default branch is unknown", async () => {
      await useGithubOrigin();
      await git(repo.dir, "remote", "set-head", "origin", "--delete");
      await git(repo.dir, "config", "remote.origin.followRemoteHEAD", "never");
      const dir = await addFeature();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-kept-not-merged", { repo: repo.dir, worktree: dir })
      );
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
    });

    it("keeps the branch under the worktree policy", async () => {
      setTeardown("worktree");
      const dir = await addFeature();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-kept-policy", { repo: repo.dir, worktree: dir })
      );
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
    });

    it("deletes an unmerged branch under the worktree+branch policy", async () => {
      setTeardown("worktree+branch");
      const dir = await addUnmerged();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: true,
        branchKept: null,
        warnings: [],
      });
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
    });

    it("warns when git refuses to delete the branch", async () => {
      setTeardown("worktree+branch");
      const dir = await addFeature();
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--force",
        path.join(tempDir("other"), "wt"),
        "feature/x"
      );
      const result = await run([dir]);
      expect(result).toMatchObject({
        branchDeleted: false,
        branchKept: "not_deleted",
        removed: dir,
      });
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(
        /^branch feature\/x not deleted: error: .*feature\/x.*\S$/su
      );
    });

    it("gives the not-deleted warning before an earlier warning", async () => {
      setTeardown("worktree+branch");
      const dir = await addFeature();
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--force",
        path.join(tempDir("other"), "wt"),
        "feature/x"
      );
      vi.stubEnv("FAKE_TERN_FAIL", "ls");
      const result = await run([dir]);
      expect(result.branchKept).toBe("not_deleted");
      expect(result.warnings).toHaveLength(2);
      expect(result.warnings[0]).toMatch(/^branch feature\/x not deleted: /u);
      expect(result.warnings[1]).toBe("tabs not closed: fake tern: ls failed");
    });

    it("leaves the branches alone for a detached worktree", async () => {
      setTeardown("worktree+branch");
      const dir = await addManaged(["--detach"]);
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-detached", { repo: repo.dir, worktree: dir })
      );
      expect(existsSync(dir)).toBeFalsy();
    });
  });

  describe("origin", () => {
    it("reads the origin once to check a branch that is not merged", async () => {
      await git(repo.dir, "remote", "set-head", "origin", "--delete");
      await git(repo.dir, "config", "remote.origin.followRemoteHEAD", "never");
      ghDefaultBranchFixture("virtusize/aoyama", "main");
      fakeMergedPrs([]);
      const dir = await addUnmerged();
      await useGithubOrigin();
      const log = await logGitCalls();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: ["kept local branch feature/x: not merged"],
      });
      expect(
        readLog(log).filter((line) => line.includes("remote get-url origin"))
      ).toHaveLength(1);
    });
  });
});
