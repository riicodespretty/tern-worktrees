import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  contract,
  ghFixture,
  ghLog,
  git,
  logGitCalls,
  ovnfsLog,
  prepareRepos,
  readLog,
  tempDir,
  ternLog,
  tmpRepo,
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
  commitIn,
  mainSnapshot,
  mainWrites,
  NAME,
  openCheckout,
  rmLogged,
  setTeardown,
  setUpCheckoutRemoval,
} from "@/commands/remove/test/remove-checkout.test-utils.ts";
import { git as gitTool } from "@/git/git.ts";

let sandbox: Sandbox;
let repo: RepoFixture;
let mount: string;

const hasBranch = async (branch: string) =>
  await gitTool.ok([
    "-C",
    repo.dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`,
  ]);

const mainBranch = async () => {
  await git(
    repo.dir,
    "branch",
    "--quiet",
    "--no-track",
    "feature/x",
    "origin/feature/x"
  );
};

describe("remove a checkout", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ mount, repo, sandbox } = await setUpCheckoutRemoval());
  });

  describe("branch of the main checkout", () => {
    it("removes the checkout and writes nothing to the main checkout when it has no local branch of that name", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      writeTernLs({ work: [repo.dir, dir] });
      const before = await mainSnapshot();
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-checkout-gone", { repo: repo.dir, worktree: dir })
      );
      expect(ovnfsLog()).toContain(`rm --force ${NAME}`);
      expect(existsSync(dir)).toBeFalsy();
      await expect(mainSnapshot()).resolves.toStrictEqual(before);
      expect({
        fetches: readLog(log).filter((line) => line.includes(" fetch")),
        gh: ghLog(),
      }).toStrictEqual({ fetches: [`-C ${dir} fetch --prune origin`], gh: [] });
    });

    it("deletes the branch of the main checkout that the checkout holds, with branch -D as its one write there, and fetches in the checkout", async () => {
      await mainBranch();
      await git(
        repo.dir,
        "config",
        "branch.feature/x.ternIssue",
        "https://github.com/virtusize/aoyama/issues/1"
      );
      const dir = await openCheckout(["feature/x"]);
      writeTernLs({ work: [repo.dir, dir, path.join(dir, "src")] });
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-deleted", { repo: repo.dir, worktree: dir })
      );
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
      expect(mainWrites(log)).toStrictEqual(["branch -D -- feature/x"]);
      await expect(
        git(
          repo.dir,
          "config",
          "--get-regexp",
          String.raw`^branch\.feature/x\.`
        )
      ).rejects.toMatchObject({ code: "git_failed" });
      const fetches = readLog(log).filter((line) => line.includes(" fetch"));
      expect(fetches).toStrictEqual([
        `-C ${dir} fetch --prune origin`,
        `-C ${dir} fetch origin`,
      ]);
    });

    it("deletes the branch of the main checkout under worktree+branch, also when it is not merged, with branch -D as its one write there and no fetch in it", async () => {
      setTeardown("worktree+branch");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/x");
      const log = await logGitCalls();
      await expect(run([dir])).resolves.toMatchObject({
        branch: "feature/x",
        branchDeleted: true,
        branchKept: null,
        warnings: [],
      });
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
      expect(mainWrites(log)).toStrictEqual(["branch -D -- feature/x"]);
      expect(
        readLog(log).filter((line) => line.startsWith(`-C ${repo.dir} fetch`))
      ).toStrictEqual([]);
    });

    it("keeps the branch under the policy worktree, with no gh and only the fetch of the guard in the checkout", async () => {
      setTeardown("worktree");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-kept-policy", { repo: repo.dir, worktree: dir })
      );
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
      expect(ghLog()).toStrictEqual([]);
      expect(
        readLog(log).filter((line) => line.includes(" fetch"))
      ).toStrictEqual([`-C ${dir} fetch --prune origin`]);
    });

    it("keeps a branch whose checkout HEAD is not merged", async () => {
      await mainBranch();
      const tip = await git(repo.dir, "rev-parse", "feature/x");
      const dir = await openCheckout(["feature/x"]);
      await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/x");
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: ["kept local branch feature/x: not merged"],
      });
      expect(existsSync(dir)).toBeFalsy();
      await expect(git(repo.dir, "rev-parse", "feature/x")).resolves.toBe(tip);
    });

    it("keeps a branch of the main checkout with a commit that the checkout does not hold", async () => {
      setTeardown("worktree+branch");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await git(repo.dir, "switch", "--quiet", "feature/x");
      await commitIn(repo.dir, "later");
      await git(repo.dir, "switch", "--quiet", "main");
      const tip = await git(repo.dir, "rev-parse", "feature/x");
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-checkout-not-held", { repo: repo.dir, worktree: dir })
      );
      expect(existsSync(dir)).toBeFalsy();
      await expect(git(repo.dir, "rev-parse", "feature/x")).resolves.toBe(tip);
    });

    it("keeps a branch that the checkout does not hold under the policy worktree, with no warning", async () => {
      setTeardown("worktree");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await git(repo.dir, "switch", "--quiet", "feature/x");
      await commitIn(repo.dir, "later");
      await git(repo.dir, "switch", "--quiet", "main");
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "policy",
        warnings: [],
      });
    });

    it("deletes the branch when a merged pull request holds the checkout HEAD, a commit that the main checkout lacks", async () => {
      await useGithubOrigin();
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/x");
      const head = await git(dir, "rev-parse", "HEAD");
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
        JSON.stringify([{ headRefOid: head.trim() }])
      );
      await expect(
        gitTool.ok([
          "-C",
          repo.dir,
          "cat-file",
          "-e",
          `${head.trim()}^{commit}`,
        ])
      ).resolves.toBeFalsy();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: true,
        branchKept: null,
      });
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
    });

    it("warns when the fetch in the checkout fails, and leaves the origin of the main checkout as it is", async () => {
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await git(
        dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("gone"), "missing.git")
      );
      const result = await run([dir]);
      expect(result.branchDeleted).toBeTruthy();
      expect(result.warnings).toStrictEqual([
        expect.stringMatching(/^fetch failed: /u),
      ]);
      await expect(git(repo.dir, "remote", "get-url", "origin")).resolves.toBe(
        `${repo.origin}\n`
      );
    });

    it("gives no branch for a detached checkout, and leaves each branch of the main checkout, also one named null", async () => {
      setTeardown("worktree+branch");
      await git(repo.dir, "branch", "--quiet", "null");
      const dir = await openCheckout();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-detached", { repo: repo.dir, worktree: dir })
      );
      expect(existsSync(dir)).toBeFalsy();
      await expect(hasBranch("null")).resolves.toBeTruthy();
    });
  });

  describe("checkouts that tern-wt does not manage", () => {
    it("refuses a checkout with a name that is not <repo>-<slug>", async () => {
      const dir = await openCheckout([], "agent-1");
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is not ${mount}/aoyama-<slug>`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses a checkout of a folder that is not a main checkout", async () => {
      const sub = path.join(repo.dir, "sub");
      mkdirSync(sub);
      const dir = await addFakeCheckout(sub, "aoyama-x");
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is a checkout of ${sub}, not of a main checkout`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses a checkout opened on a different checkout", async () => {
      const first = await openCheckout([], "aoyama-a");
      const dir = await addFakeCheckout(first, "aoyama-a-b");
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is a checkout of ${first}, not of a main checkout`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses a folder inside a checkout", async () => {
      const dir = await openCheckout();
      const inner = path.join(dir, "src");
      mkdirSync(inner);
      await expect(run([inner, "--force"])).rejects.toMatchObject({
        code: "not_managed",
        message: `${inner} is not the top directory of the checkout ${dir}`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(inner)).toBeTruthy();
    });

    it("refuses a checkout whose source folder is gone", async () => {
      const other = await tmpRepo("aoyama");
      const dir = await addFakeCheckout(other.dir, "aoyama-y");
      rmSync(other.dir, { force: true, recursive: true });
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is a checkout of ${other.dir}, not of a main checkout`,
      });
      expect(rmLogged()).toBeFalsy();
    });

    it("refuses a folder in no checkout and outside the worktree root", async () => {
      const outside = tempDir("outside");
      await expect(run([outside])).rejects.toMatchObject({
        code: "not_managed",
        message: `${outside} is not under ${path.join(sandbox.wtHome, "worktrees")}`,
      });
      expect(ovnfsLog()).toStrictEqual(["ls --json"]);
    });

    it('refuses a checkout and starts no ovnfs process when the options file says "checkout": "linked"', async () => {
      const dir = await openCheckout();
      writeFileSync(
        path.join(sandbox.pluginData, "config.json"),
        JSON.stringify({ checkout: "linked" })
      );
      const before = ovnfsLog();
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is not under ${path.join(sandbox.wtHome, "worktrees")}`,
      });
      expect(ovnfsLog()).toStrictEqual(before);
      expect(existsSync(dir)).toBeTruthy();
    });

    it("tears down a checkout whose ovnfs path goes through a symbolic link", async () => {
      const link = path.join(tempDir("link"), "ovnfs");
      mkdirSync(sandbox.ovnfsDir, { recursive: true });
      symlinkSync(sandbox.ovnfsDir, link);
      vi.stubEnv("FAKE_OVNFS_DIR", link);
      const listed = await openCheckout();
      expect(listed).toBe(path.join(link, "mount", NAME));
      await expect(run([listed])).resolves.toMatchObject({
        removed: path.join(mount, NAME),
      });
      expect(existsSync(listed)).toBeFalsy();
    });
  });

  describe("ovnfs failures", () => {
    it("gives ovnfs_failed when ovnfs rm fails, and closes no tab and keeps the branch", async () => {
      setTeardown("worktree+branch");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      writeTernLs({ work: [dir] });
      vi.stubEnv("FAKE_OVNFS_FAIL", "rm");
      await expect(run([dir])).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: rm failed",
      });
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("gives ovnfs_failed when ovnfs ls fails", async () => {
      const dir = await openCheckout();
      vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
      await expect(run([dir])).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: ls failed",
      });
      expect(existsSync(dir)).toBeTruthy();
    });
  });
});
