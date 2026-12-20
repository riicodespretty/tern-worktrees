import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import type { Repo } from "@test/harness/repo.ts";
import { failGit, fakeOvnfs, fakeTool, spawned } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

const URL = "https://github.com/me/repo/issues/42";
const OTHER = "https://github.com/me/repo/issues/43";
const BASE = "feat/42-fix-login-bug";
const ISSUE = { number: 42, title: "Fix the login bug", url: URL };

const failed = (code: string, message: string, extra = {}) => ({
  code: 1,
  json: { error: { code, message, ...extra } },
});

const useGithubOrigin = async (repo: Repo) => {
  const served = path.join(repo.home, "github");
  mkdirSync(path.join(served, "me"), { recursive: true });
  symlinkSync(
    path.join(path.dirname(repo.root), "origin.git"),
    path.join(served, "me", "repo.git")
  );
  vi.stubEnv(
    "GIT_SSH_COMMAND",
    `sh -c 'for a; do c=$a; done; cd ${served} && eval "git \${c#git-}"' ssh`
  );
  await repo.git("remote", "set-url", "origin", "git@github.com:me/repo.git");
};

interface IssueView {
  issueType?: { name: string };
  labels?: { name: string }[];
  state?: string;
}

const fakeIssue = (extra: IssueView = {}) =>
  fakeTool("gh", (args) => {
    if (args[0] === "pr") {
      return {
        stdout: JSON.stringify({
          headRefName: "main",
          isCrossRepository: false,
        }),
      };
    }

    return {
      stdout: JSON.stringify({
        issueType: null,
        labels: [],
        number: 42,
        state: "OPEN",
        title: "Fix the login bug",
        ...extra,
      }),
    };
  });

describe("create --issue", () => {
  const repo = useRepo("origin");

  const wt = (slug: string) =>
    path.join(repo.home, "tern-wt", "worktrees", "repo", slug);

  const issue = async (...args: string[]) =>
    await repo.cli(
      "create",
      "--repo",
      repo.root,
      "--no-tab",
      "--issue",
      ...args
    );

  const suggest = async (...args: string[]) =>
    await issue(...args, "--suggest");

  const tagged = async (branch: string, ternIssue: string) => {
    await repo.git("branch", branch);
    await repo.git("config", `branch.${branch}.ternIssue`, ternIssue);
  };

  it("makes the worktree of the issue branch after a fetch, also with a fresh FETCH_HEAD of origin, and reuses it", async () => {
    await useGithubOrigin(repo);
    const gh = fakeIssue();
    const file = path.join(repo.root, ".git", "FETCH_HEAD");
    writeFileSync(file, "abc\t\tbranch 'main' of git@github.com:me/repo\n");
    utimesSync(file, new Date(), new Date());
    await expect(issue("42")).resolves.toMatchObject({
      json: {
        branch: BASE,
        issue: ISSUE,
        path: wt("feat-42-fix-login-bug"),
        status: "created",
      },
    });
    expect(gh.calls).toStrictEqual([
      [
        "issue",
        "view",
        "42",
        "--repo",
        "me/repo",
        "--json",
        "number,title,labels,issueType,state",
      ],
    ]);
    expect(spawned().filter((call) => call.includes("fetch"))).toHaveLength(1);
    await expect(
      repo.git(
        "-C",
        wt("feat-42-fix-login-bug"),
        "config",
        `branch.${BASE}.ternIssue`
      )
    ).resolves.toBe(`${URL}\n`);
    await expect(issue("#42")).resolves.toMatchObject({
      json: { branch: BASE, status: "reused" },
    });
  });

  it("suggests the branch and changes nothing, with a warning for a closed issue", async () => {
    await useGithubOrigin(repo);
    fakeIssue({ state: "CLOSED" });
    await expect(suggest(URL)).resolves.toMatchObject({
      json: {
        branch: BASE,
        issue: ISSUE,
        repo: repo.root,
        warnings: [`issue closed: ${URL}`],
      },
    });
    await expect(repo.git("branch", "--list", BASE)).resolves.toBe("");
    await expect(issue(URL)).resolves.toMatchObject({
      json: { warnings: [`issue closed: ${URL}`] },
    });
  });

  it.each([
    [
      "a branch whose ternIssue names the issue before one without",
      { "feat/42": null, "fix/42-old": URL },
      {},
      "fix/42-old",
    ],
    [
      "-2 when the name records a different issue",
      { [BASE]: OTHER },
      {},
      `${BASE}-2`,
    ],
    [
      "the next free suffix",
      { [BASE]: OTHER, [`${BASE}-2`]: OTHER },
      {},
      `${BASE}-3`,
    ],
    [
      "a new name next to a longer issue number and a ternIssue that is no issue",
      { "feat/420-x": null, "feat/42": "junk" },
      {},
      BASE,
    ],
    [
      "a new name next to the ternIssue of a pull request",
      { "feat/42": "https://github.com/me/repo/pull/42" },
      {},
      BASE,
    ],
    [
      "fix/ for the Bug issue type",
      {},
      { issueType: { name: "Bug" } },
      "fix/42-fix-login-bug",
    ],
    [
      "fix/ for a fix label in any case",
      {},
      { labels: [{ name: "Regression" }] },
      "fix/42-fix-login-bug",
    ],
  ])("suggests %s", async (_name, branches, view, branch) => {
    await useGithubOrigin(repo);
    fakeIssue(view);

    for (const [name, ternIssue] of Object.entries(branches)) {
      // oxlint-disable-next-line no-await-in-loop -- git writes one config file, so the branches go in one at a time.
      await (ternIssue === null
        ? repo.git("branch", name)
        : tagged(name, ternIssue));
    }

    await expect(suggest("42")).resolves.toMatchObject({ json: { branch } });
  });

  it("takes a --branch name, also one that exists, and reuses a branch only on origin", async () => {
    await useGithubOrigin(repo);
    fakeIssue();
    await expect(suggest("42", "--branch", "mine")).resolves.toMatchObject({
      json: { branch: "mine" },
    });
    await repo.git("push", "-q", "origin", "HEAD:refs/heads/feat/42-y");
    await expect(issue("42")).resolves.toMatchObject({
      json: { branch: "feat/42-y", status: "created" },
    });
    await expect(issue("42", "--branch", "feat/42-y")).resolves.toMatchObject({
      json: { branch: "feat/42-y", status: "reused" },
    });
  });

  it("opens the pull request of a pull request URL", async () => {
    await useGithubOrigin(repo);
    fakeIssue();
    await expect(
      issue("https://github.com/me/repo/pull/5")
    ).resolves.toMatchObject({
      json: { branch: "main", owner: "main" },
    });
  });

  it("uses the clone in the clone root without --repo", async () => {
    await useGithubOrigin(repo);
    fakeIssue();
    repo.config({ cloneRoot: path.join(repo.home, "dev") });
    const clone = path.join(repo.home, "dev", "me", "repo");
    await repo.git("clone", "-q", repo.root, clone);
    await repo.git(
      "-C",
      clone,
      "remote",
      "set-url",
      "origin",
      "git@github.com:me/repo.git"
    );
    await expect(
      repo.cli("create", "--issue", URL, "--suggest")
    ).resolves.toMatchObject({ json: { branch: BASE, repo: clone } });
  });

  it.each([
    [["--issue", "nope"], "bad issue reference nope"],
    [["--issue", "42"], "an issue number needs --repo"],
    [["--issue", "42", "--new"], "--issue does not combine with --pr or --new"],
    [["--suggest", "--branch", "x"], "--suggest needs --issue"],
  ])("refuses %j with bad_args", async (args, message) => {
    await expect(repo.cli("create", ...args)).resolves.toMatchObject(
      failed("bad_args", message)
    );
  });

  it("refuses a bad --branch for a suggestion, --branch for a pull request URL, and an origin that is not on GitHub", async () => {
    await expect(issue("42")).resolves.toMatchObject(
      failed("bad_args", "--issue needs a GitHub origin")
    );
    await useGithubOrigin(repo);
    fakeIssue();
    await expect(suggest("42", "--branch", "a..b")).resolves.toMatchObject(
      failed("bad_args", "bad branch name a..b")
    );
    await expect(
      issue("https://github.com/me/repo/pull/5", "--branch", "x")
    ).resolves.toMatchObject(
      failed(
        "bad_args",
        "--branch and --suggest do not apply to a pull request URL"
      )
    );
  });

  it("gives not_cloned for an issue of a different repository, and git_failed when git cannot read a ternIssue", async () => {
    await useGithubOrigin(repo);
    fakeIssue();
    const other = path.join(repo.home, "Developer", "me", "other");
    await expect(
      issue("https://github.com/me/other/issues/1")
    ).resolves.toMatchObject(
      failed("not_cloned", `me/other is not cloned at ${other}`, {
        path: other,
        repo: "me/other",
      })
    );
    await repo.git("branch", "feat/42-old");
    failGit((args) => args.includes("--get"), "fatal: bad config line 1", 3);
    await expect(suggest("42")).resolves.toMatchObject(
      failed("git_failed", "fatal: bad config line 1")
    );
  });
});

describe("create --issue with ovnfs checkouts", () => {
  const repo = useRepo("checkout");

  const checkout = () =>
    path.join(path.dirname(repo.root), "ovnfs", "mount", "repo-feature");

  it("reuses the branch of a managed checkout by the ternIssue in the checkout, and records it there", async () => {
    await repo.git("remote", "add", "origin", "git@github.com:me/repo.git");
    fakeOvnfs(repo);
    fakeIssue();
    await repo.git("-C", checkout(), "config", "branch.feature.ternIssue", URL);
    await repo.git("-C", checkout(), "switch", "-q", "-c", "feat/42");
    await repo.git("-C", checkout(), "config", "branch.feat/42.ternIssue", URL);

    const run = await repo.cli(
      "create",
      "--repo",
      repo.root,
      "--issue",
      "42",
      "--no-tab"
    );

    expect(run.json).toMatchObject({
      branch: "feat/42",
      path: checkout(),
      status: "reused",
    });
    await expect(
      repo.git("config", "--get", "--default=none", "branch.feat/42.ternIssue")
    ).resolves.toBe("none\n");
  });
});
