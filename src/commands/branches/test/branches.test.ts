import { existsSync, readFileSync, statSync, utimesSync } from "node:fs";
import path from "node:path";

import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import {
  contract,
  ghDefaultBranchFixture,
  ghFixture,
  ghLog,
  git,
  gitShim,
  logGitCalls,
  prepareRepos,
  readLog,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  useOmp,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/branches/branches.ts";
import { worktreePath, worktreeRoot } from "@/config/paths/paths.ts";

const GITHUB_ORIGIN = "git@github.com:me/aoyama.git";

const PR_LIST = [
  "pr",
  "list",
  "--repo",
  "me/aoyama",
  "--state",
  "open",
  "--limit",
  "200",
  "--json",
  "number,title,headRefName,isCrossRepository",
];

const PRS = [
  {
    headRefName: "feature/x",
    isCrossRepository: false,
    number: 7,
    title: "Add x",
  },
  {
    headRefName: "patch-1",
    isCrossRepository: true,
    number: 9,
    title: "Fork fix",
  },
];

let sandbox: Sandbox;

const pushDatedBranch = async (
  repo: RepoFixture,
  branch: string,
  date: string
) => {
  vi.stubEnv("GIT_COMMITTER_DATE", date);
  await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", branch);
  await git(repo.dir, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
  await git(repo.dir, "reset", "--quiet", "--hard", "origin/main");
  vi.stubEnv("GIT_COMMITTER_DATE", undefined);
};

describe("branches command", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    sandbox = useSandbox();
  });

  describe(run, () => {
    it("lists remote branches newest first, open PRs and worktrees", async () => {
      const repo = await tmpRepo("aoyama");
      await pushDatedBranch(repo, "aaa", "2000-01-01T00:00:00Z");
      await pushDatedBranch(repo, "zzz", "2031-01-01T00:00:00Z");
      await pushDatedBranch(repo, "feature/x", "2030-01-01T00:00:00Z");
      await useGithubOrigin(GITHUB_ORIGIN);
      ghFixture(PR_LIST, JSON.stringify(PRS));
      const managed = worktreePath(await worktreeRoot(), "aoyama", "feature/x");
      await git(repo.dir, "worktree", "add", "--quiet", managed, "feature/x");
      const outside = path.join(tempDir("wt"), "zzz");
      await git(repo.dir, "worktree", "add", "--quiet", outside, "zzz");
      await expect(run(["--repo", repo.dir])).resolves.toStrictEqual({
        branches: ["zzz", "feature/x", "main", "aaa"],
        default: "main",
        name: "aoyama",
        prs: [
          { branch: "feature/x", fork: false, number: 7, title: "Add x" },
          { branch: "patch-1", fork: true, number: 9, title: "Fork fix" },
        ],
        prsFailed: false,
        repo: repo.dir,
        warnings: [],
        worktrees: [
          {
            branch: "main",
            kind: null,
            main: true,
            managed: false,
            owner: null,
            path: repo.dir,
          },
          {
            branch: "feature/x",
            kind: "linked",
            main: false,
            managed: true,
            owner: "tern",
            path: managed,
          },
          {
            branch: "zzz",
            kind: "linked",
            main: false,
            managed: false,
            owner: null,
            path: outside,
          },
        ],
      });
    });

    it("tells tern-managed worktrees from omp-owned ones in the omp root", async () => {
      const repo = await tmpRepo("aoyama");
      const base = tempDir("omp-wt");
      useOmp({ base, clone: false });
      const managed = path.join(base, "aoyama", "feature-x");
      const ompOwned = path.join(base, "feature-y-abc1234");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "feature/x",
        managed
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "feature/y",
        ompOwned
      );
      const result = await run(["--repo", repo.dir, "--offline"]);
      expect(result.worktrees).toStrictEqual([
        {
          branch: "main",
          kind: null,
          main: true,
          managed: false,
          owner: null,
          path: repo.dir,
        },
        {
          branch: "feature/x",
          kind: "linked",
          main: false,
          managed: true,
          owner: "tern",
          path: managed,
        },
        {
          branch: "feature/y",
          kind: "linked",
          main: false,
          managed: false,
          owner: "omp",
          path: ompOwned,
        },
      ]);
      expect(result.warnings).toStrictEqual([]);
    });

    it("fails closed with omp_failed when omp fails", async () => {
      const repo = await tmpRepo("aoyama");
      useOmp({ clone: false });
      vi.stubEnv("FAKE_OMP_FAIL", "config");
      await expect(
        run(["--repo", repo.dir, "--offline"])
      ).rejects.toMatchObject({ code: "omp_failed" });
    });

    it("lists local and origin branches once each, newest first", async () => {
      const repo = await tmpRepo("aoyama");
      await pushDatedBranch(repo, "feature/x", "2030-01-01T00:00:00Z");
      vi.stubEnv("GIT_COMMITTER_DATE", "2031-01-01T00:00:00Z");
      await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "local");
      await git(repo.dir, "branch", "feature/local");
      await git(repo.dir, "reset", "--quiet", "--hard", "origin/main");
      vi.stubEnv("GIT_COMMITTER_DATE", undefined);
      await git(repo.dir, "branch", "feature/x", "origin/feature/x");
      await git(repo.dir, "tag", "v1");
      const result = await run(["--repo", repo.dir]);
      expect(result.branches).toStrictEqual([
        "feature/local",
        "feature/x",
        "main",
      ]);
    });

    it("fetches with prune before it lists", async () => {
      const repo = await tmpRepo("aoyama");
      await repo.pushBranch("gone");
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(repo.origin, "branch", "-D", "gone");
      await repo.pushBranch("fresh");
      const result = await run(["--repo", repo.dir]);
      expect(result.branches.toSorted()).toStrictEqual(["fresh", "main"]);
      expect(result.prs).toStrictEqual([]);
      expect({
        prsFailed: result.prsFailed,
        warnings: result.warnings,
      }).toStrictEqual({ prsFailed: false, warnings: [] });
      expect(existsSync(sandbox.ghLog)).toBeFalsy();
    });

    it("reads only local refs offline and leaves FETCH_HEAD untouched", async () => {
      const repo = await tmpRepo("aoyama");
      await git(repo.dir, "fetch", "--quiet", "origin");
      const fetchHead = path.join(repo.dir, ".git", "FETCH_HEAD");

      const fetchHeadState = () => ({
        content: readFileSync(fetchHead, "utf-8"),
        mtime: statSync(fetchHead).mtimeMs,
      });

      const past = new Date("2000-01-01T00:00:00Z");
      utimesSync(fetchHead, past, past);
      const before = fetchHeadState();
      await git(repo.origin, "branch", "pushed", "main");
      await git(repo.dir, "branch", "local-only");
      const offline = await run(["--repo", repo.dir, "--offline"]);
      expect({
        ...offline,
        branches: offline.branches.toSorted(),
      }).toStrictEqual({
        branches: ["local-only", "main"],
        default: "main",
        name: "aoyama",
        prs: [],
        prsFailed: false,
        repo: repo.dir,
        warnings: [],
        worktrees: [
          {
            branch: "main",
            kind: null,
            main: true,
            managed: false,
            owner: null,
            path: repo.dir,
          },
        ],
      });
      expect(fetchHeadState()).toStrictEqual(before);
      const online = await run(["--repo", repo.dir]);
      expect(online.branches.toSorted()).toStrictEqual([
        "local-only",
        "main",
        "pushed",
      ]);
    });

    it("gives no PRs and makes no gh call offline", async () => {
      const repo = await tmpRepo("aoyama");
      await useGithubOrigin(GITHUB_ORIGIN);
      ghFixture(PR_LIST, JSON.stringify(PRS));
      const offline = await run(["--repo", repo.dir, "--offline"]);
      expect({
        prs: offline.prs,
        prsFailed: offline.prsFailed,
        warnings: offline.warnings,
      }).toStrictEqual({ prs: [], prsFailed: false, warnings: [] });
      expect(existsSync(sandbox.ghLog)).toBeFalsy();
      const online = await run(["--repo", repo.dir]);
      expect({ prs: online.prs, prsFailed: online.prsFailed }).toStrictEqual({
        prs: [
          { branch: "feature/x", fork: false, number: 7, title: "Add x" },
          { branch: "patch-1", fork: true, number: 9, title: "Fork fix" },
        ],
        prsFailed: false,
      });
      expect(ghLog().join("\n")).toContain("pr list");
    });

    it("offline, gives the current branch as default when origin/HEAD is unset", async () => {
      const repo = await tmpRepo("aoyama");
      await useGithubOrigin(GITHUB_ORIGIN);
      await git(repo.dir, "remote", "set-head", "origin", "--delete");
      ghDefaultBranchFixture("me/aoyama", "develop");
      await git(repo.dir, "switch", "--quiet", "-c", "work");
      const offline = await run(["--repo", repo.dir, "--offline"]);
      expect(offline.default).toBe("work");
      expect(existsSync(sandbox.ghLog)).toBeFalsy();
    });

    it("warns and lists the known branches when the fetch fails", async () => {
      const repo = await tmpRepo("aoyama", "feature/x");
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(
        repo.dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("missing"), "nope.git")
      );
      const result = await run(["--repo", repo.dir]);
      expect(result.branches.toSorted()).toStrictEqual(["feature/x", "main"]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/^fetch failed: \S[\s\S]*\S$/u);
    });

    it("warns, gives no PRs and sets prsFailed when gh fails", async () => {
      const repo = await tmpRepo("app");
      await pushDatedBranch(repo, "x", "2030-01-01T00:00:00Z");
      await useGithubOrigin(GITHUB_ORIGIN);
      const managed = worktreePath(await worktreeRoot(), "app", "x");
      await git(repo.dir, "worktree", "add", "--quiet", managed, "x");
      await expect(
        cliJson(["branches", "--repo", repo.dir])
      ).resolves.toStrictEqual(
        contract("branches-pr-list-failed", {
          repo: repo.dir,
          worktree: managed,
        })
      );
    });

    it("lists local branches newest first without an origin", async () => {
      const repo = await tmpRepo("aoyama");
      await git(repo.dir, "remote", "remove", "origin");
      vi.stubEnv("GIT_COMMITTER_DATE", "2030-01-01T00:00:00Z");
      await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "new");
      await git(repo.dir, "branch", "newer");
      await git(repo.dir, "reset", "--quiet", "--hard", "HEAD~1");
      vi.stubEnv("GIT_COMMITTER_DATE", undefined);
      await git(repo.dir, "branch", "aaa");
      await git(repo.dir, "tag", "v1");
      const result = await run(["--repo", repo.dir]);
      expect(result.branches[0]).toBe("newer");
      const { branches, prs, prsFailed, warnings } = result;
      expect({
        branches: branches.toSorted(),
        default: result.default,
        prs,
        prsFailed,
        warnings,
      }).toStrictEqual({
        branches: ["aaa", "main", "newer"],
        default: "main",
        prs: [],
        prsFailed: false,
        warnings: [],
      });
      expect(existsSync(sandbox.ghLog)).toBeFalsy();
    });

    it("accepts a dir inside the repo", async () => {
      const repo = await tmpRepo("aoyama");
      const worktree = path.join(tempDir("wt"), "x");
      await git(repo.dir, "worktree", "add", "--quiet", "-b", "x", worktree);
      const result = await run(["--repo", worktree]);
      expect(result.repo).toBe(repo.dir);
      expect(result.name).toBe("aoyama");
    });

    it("raises bad_args without --repo", async () => {
      await expect(run([])).rejects.toMatchObject({
        code: "bad_args",
        message: "branches needs --repo <dir>",
      });
    });

    it("raises not_a_repo outside a repo", async () => {
      const plain = tempDir("plain");
      await expect(run(["--repo", plain])).rejects.toMatchObject({
        code: "not_a_repo",
        message: `${plain} is not in a git repository`,
      });
    });

    it("raises git_failed when git cannot list the branches", async () => {
      const repo = await tmpRepo("aoyama");
      await gitShim(
        `case " $* " in *" for-each-ref "*) echo 'for-each-ref broke' >&2; exit 1;; esac`
      );
      await expect(run(["--repo", repo.dir])).rejects.toMatchObject({
        code: "git_failed",
        message: "for-each-ref broke",
      });
    });
  });

  describe("origin", () => {
    it("reads the origin once online when origin/HEAD is unset", async () => {
      const repo = await tmpRepo("aoyama");
      await git(repo.dir, "remote", "set-head", "origin", "--delete");
      await git(repo.dir, "config", "remote.origin.followRemoteHEAD", "never");
      ghDefaultBranchFixture("me/aoyama", "develop");
      await useGithubOrigin(GITHUB_ORIGIN);
      const log = await logGitCalls();
      const result = await run(["--repo", repo.dir]);
      expect(result.default).toBe("develop");
      expect(
        readLog(log).filter((line) => line.includes("remote get-url origin"))
      ).toHaveLength(1);
    });
  });

  describe("contract fixtures", () => {
    it("answers branches through the CLI main function with the contract fixture", async () => {
      const repo = await tmpRepo("app");
      await pushDatedBranch(repo, "x", "2030-01-01T00:00:00Z");
      await useGithubOrigin(GITHUB_ORIGIN);
      ghFixture(
        PR_LIST,
        JSON.stringify([
          {
            headRefName: "fix-login",
            isCrossRepository: false,
            number: 7,
            title: "Fix login",
          },
        ])
      );
      const managed = worktreePath(await worktreeRoot(), "app", "x");
      await git(repo.dir, "worktree", "add", "--quiet", managed, "x");
      await expect(
        cliJson(["branches", "--repo", repo.dir])
      ).resolves.toStrictEqual(
        contract("branches", { repo: repo.dir, worktree: managed })
      );
    });

    it("answers branches --offline through the CLI main function with the contract fixture", async () => {
      const repo = await tmpRepo("app");
      await pushDatedBranch(repo, "x", "2030-01-01T00:00:00Z");
      await expect(
        cliJson(["branches", "--repo", repo.dir, "--offline"])
      ).resolves.toStrictEqual(
        contract("branches-offline", { repo: repo.dir })
      );
    });
  });
});
