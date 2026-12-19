import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  contract,
  ghFixture,
  ghLog,
  git,
  logGitCalls,
  managedPath,
  prepareRepos,
  readLog,
  spawnCli,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  useOmp,
  useOvnfs,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { Json, RepoFixture } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const ONE_LINE = /^[^\n]+\n$/u;

const GITHUB_ORIGIN = "git@github.com:me/app.git";

const PR_LIST = [
  "pr",
  "list",
  "--repo",
  "me/app",
  "--state",
  "open",
  "--limit",
  "200",
  "--json",
  "number,title,headRefName,isCrossRepository",
];

interface BranchesOutput {
  branches: string[];
  default: string;
  name: string;
  prs: Json[];
  prsFailed: boolean;
  repo: string;
  warnings: string[];
  worktrees: Json[];
}

let repo: RepoFixture;

const branchesJson = async (...args: string[]) => {
  const { status, stderr, stdout } = await spawnCli(["branches", ...args]);
  expect({ status, stderr }).toStrictEqual({ status: 0, stderr: "" });
  expect(stdout).toMatch(ONE_LINE);

  // SAFETY: on exit 0, branches prints one JSON object of this shape on standard output.
  return JSON.parse(stdout) as BranchesOutput;
};

const pushDatedBranch = async (branch: string, date: string) => {
  vi.stubEnv("GIT_COMMITTER_DATE", date);
  await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", branch);
  await git(repo.dir, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
  await git(repo.dir, "reset", "--quiet", "--hard", "origin/main");
  vi.stubEnv("GIT_COMMITTER_DATE", undefined);
};

const fetchCalls = (log: string) =>
  readLog(log).filter((call) => call.includes(" fetch "));

const linkedEntry = (
  dir: string,
  branch: string | null,
  ownerName: string | null
) => ({
  branch,
  kind: "linked",
  main: false,
  managed: ownerName === "tern",
  owner: ownerName,
  path: dir,
});

const checkoutEntry = (dir: string, branch: string | null) => ({
  branch,
  kind: "checkout",
  main: false,
  managed: true,
  owner: "tern",
  path: dir,
});

describe("tern-wt branches", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    useSandbox();
    vi.stubEnv("HOME", tempDir("home"));
    repo = await tmpRepo("app");
  });

  it("fails with bad_args branches needs --repo <dir> without --repo", async () => {
    const message = "branches needs --repo <dir>";
    await expect(spawnCli(["branches"])).resolves.toStrictEqual({
      status: 1,
      stderr: `${message}\n`,
      stdout: `${JSON.stringify({ error: { code: "bad_args", message } })}\n`,
    });
  });

  it("lists the branches by the date of their tip, newest first", async () => {
    await pushDatedBranch("aaa", "2000-01-01T00:00:00Z");
    await pushDatedBranch("zzz", "2031-01-01T00:00:00Z");
    await pushDatedBranch("feature/x", "2030-01-01T00:00:00Z");
    const { branches } = await branchesJson("--repo", repo.dir);
    expect(branches).toStrictEqual(["zzz", "feature/x", "main", "aaa"]);
  });

  it("lists a name on a local branch and on origin one time", async () => {
    await pushDatedBranch("feature/x", "2030-01-01T00:00:00Z");
    await git(repo.dir, "branch", "feature/x", "origin/feature/x");
    const { branches } = await branchesJson("--repo", repo.dir);
    expect(branches).toStrictEqual(["feature/x", "main"]);
  });

  it("runs git fetch --prune origin online, so a branch deleted on origin is gone", async () => {
    await repo.pushBranch("gone");
    await git(repo.dir, "fetch", "--quiet", "origin");
    await git(repo.origin, "branch", "-D", "gone");
    const log = await logGitCalls();
    const { branches } = await branchesJson("--repo", repo.dir);
    expect(branches).toStrictEqual(["main"]);
    expect(fetchCalls(log)).toStrictEqual([
      `-C ${repo.dir} fetch --prune origin`,
    ]);
  });

  it("warns fetch failed and lists the known branches when the fetch fails", async () => {
    await repo.pushBranch("feature/x");
    await git(repo.dir, "fetch", "--quiet", "origin");
    await git(
      repo.dir,
      "remote",
      "set-url",
      "origin",
      path.join(tempDir("missing"), "nope.git")
    );
    const { branches, warnings } = await branchesJson("--repo", repo.dir);
    expect(branches.toSorted()).toStrictEqual(["feature/x", "main"]);
    expect(warnings).toStrictEqual([
      expect.stringMatching(/^fetch failed: \S/u),
    ]);
  });

  it("gives the open pull requests of gh pr list in prs", async () => {
    await useGithubOrigin(GITHUB_ORIGIN);
    ghFixture(
      PR_LIST,
      JSON.stringify([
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
      ])
    );
    const { prs, prsFailed, warnings } = await branchesJson("--repo", repo.dir);
    expect({ prs, prsFailed, warnings }).toStrictEqual({
      prs: [
        { branch: "feature/x", fork: false, number: 7, title: "Add x" },
        { branch: "patch-1", fork: true, number: 9, title: "Fork fix" },
      ],
      prsFailed: false,
      warnings: [],
    });
    expect(ghLog()).toContain(PR_LIST.join(" "));
  });

  it("gives prsFailed true, no prs and a warning pr list failed: when gh fails", async () => {
    await pushDatedBranch("x", "2030-01-01T00:00:00Z");
    await useGithubOrigin(GITHUB_ORIGIN);
    const worktree = managedPath("x", "app");
    await git(repo.dir, "worktree", "add", "--quiet", worktree, "x");
    await expect(branchesJson("--repo", repo.dir)).resolves.toStrictEqual(
      contract("branches-pr-list-failed", { repo: repo.dir, worktree })
    );
  });

  it("with --offline runs no fetch and no gh, and gives no prs with prsFailed false", async () => {
    await pushDatedBranch("x", "2030-01-01T00:00:00Z");
    await useGithubOrigin(GITHUB_ORIGIN);
    ghFixture(PR_LIST, "[]");
    const log = await logGitCalls();
    await expect(
      branchesJson("--repo", repo.dir, "--offline")
    ).resolves.toStrictEqual(contract("branches-offline", { repo: repo.dir }));
    expect(fetchCalls(log)).toStrictEqual([]);
    expect(ghLog()).toStrictEqual([]);
  });

  it("gives the main checkout main true and kind null, and the other worktrees kind linked with their owner and managed", async () => {
    const base = tempDir("omp-wt");
    useOmp({ base, clone: false });
    const managed = path.join(base, "app", "feature-x");
    const ompOwned = path.join(base, "feature-y-abc1234");
    const outside = path.join(tempDir("wt"), "z");
    await git(repo.dir, "worktree", "add", "--quiet", "-b", "x", managed);
    await git(repo.dir, "worktree", "add", "--quiet", "-b", "y", ompOwned);
    await git(repo.dir, "worktree", "add", "--quiet", "-b", "z", outside);

    const { worktrees } = await branchesJson("--repo", repo.dir, "--offline");
    const [main, ...others] = worktrees;

    expect(main).toStrictEqual({
      branch: "main",
      kind: null,
      main: true,
      managed: false,
      owner: null,
      path: repo.dir,
    });
    expect(others).toHaveLength(3);
    expect(others).toStrictEqual(
      expect.arrayContaining([
        linkedEntry(managed, "x", "tern"),
        linkedEntry(ompOwned, "y", "omp"),
        linkedEntry(outside, "z", null),
      ])
    );
  });

  it("lists the managed checkouts last with kind checkout, and the branch that only a checkout holds", async () => {
    const linked = managedPath("x", "app");
    await git(repo.dir, "worktree", "add", "--quiet", "--detach", linked);
    useOvnfs();
    const onBranch = await addFakeCheckout(repo.dir, "app-b");
    const detached = await addFakeCheckout(repo.dir, "app-a");
    vi.stubEnv("GIT_COMMITTER_DATE", "2040-01-01T00:00:00Z");
    await git(onBranch, "switch", "--quiet", "-c", "only-here");
    await git(onBranch, "commit", "--quiet", "--allow-empty", "-m", "here");
    vi.stubEnv("GIT_COMMITTER_DATE", undefined);

    const { branches, worktrees } = await branchesJson(
      "--repo",
      repo.dir,
      "--offline"
    );

    expect(branches).toStrictEqual(["only-here", "main"]);
    expect(worktrees).toStrictEqual([
      {
        branch: "main",
        kind: null,
        main: true,
        managed: false,
        owner: null,
        path: repo.dir,
      },
      linkedEntry(linked, null, "tern"),
      checkoutEntry(detached, null),
      checkoutEntry(onBranch, "only-here"),
    ]);
  });

  it("with --repo in a checkout gives the main checkout, and runs no fetch in the checkout", async () => {
    useOvnfs();
    const checkout = await addFakeCheckout(repo.dir, "app-b");
    mkdirSync(path.join(checkout, "src"));
    const log = await logGitCalls();

    const { name, repo: root } = await branchesJson(
      "--repo",
      path.join(checkout, "src")
    );

    expect({ name, root }).toStrictEqual({ name: "app", root: repo.dir });
    expect(fetchCalls(log)).toStrictEqual([
      `-C ${repo.dir} fetch --prune origin`,
    ]);
  });

  it("gives prsFailed false and calls no gh for an origin that is not GitHub", async () => {
    const { prs, prsFailed, warnings } = await branchesJson("--repo", repo.dir);
    expect({ prs, prsFailed, warnings }).toStrictEqual({
      prs: [],
      prsFailed: false,
      warnings: [],
    });
    expect(ghLog()).toStrictEqual([]);
  });
});
