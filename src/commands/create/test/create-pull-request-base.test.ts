import path from "node:path";

import { exec } from "@test/harness/global-setup.ts";
import { useGithubOrigin, useRepo } from "@test/harness/repo.ts";
import { failGit, fakeOvnfs, fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestBase } from "@/commands/create/plan.ts";
import { factsOf } from "@/commands/create/test/plan.fixture.ts";
import type { Row } from "@/commands/create/test/plan.fixture.ts";

const baseOf = async (dir: string, branch: string) => {
  const key = `branch.${branch}.gh-merge-base`;
  const read = await exec("git", ["-C", dir, "config", "--get", key]);

  return `${read.status} ${read.stdout.trim()}`;
};

const NEW = ["--branch", "n", "--new"];

describe(pullRequestBase, () => {
  it.each([
    [
      "a new branch with origin",
      { defaultBranch: "develop", target: { isNew: true } },
      "develop",
    ],
    [
      "a new branch without origin",
      {
        origin: { github: null, present: false, url: "" },
        target: { isNew: true },
      },
      null,
    ],
    ["a branch that is not new", {}, null],
    [
      "a fork pull request",
      { target: { branch: "pr-7", forkPr: "7", pr: "7" } },
      null,
    ],
  ] satisfies [string, Row, string | null][])(
    "gives the base of %s",
    (_name, row, base) => {
      expect(pullRequestBase(factsOf(row))).toBe(base);
    }
  );
});

describe("create: the pull request base", () => {
  const repo = useRepo("origin");

  const wt = (slug: string) =>
    path.join(repo.home, "tern-wt", "worktrees", "repo", slug);

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...args);

  it("records the branch of origin/HEAD for a new branch, which starts there", async () => {
    await repo.git("commit", "-q", "--allow-empty", "-m", "develop");
    await repo.git("push", "-q", "origin", "HEAD:refs/heads/develop");
    await repo.git("remote", "set-head", "origin", "develop");

    await expect(create(...NEW)).resolves.toMatchObject({
      json: { status: "created", warnings: [] },
    });
    await expect(baseOf(wt("n"), "n")).resolves.toBe("0 develop");
    await expect(repo.git("-C", wt("n"), "rev-parse", "HEAD")).resolves.toBe(
      await repo.git("rev-parse", "origin/develop")
    );
  });

  it("records nothing for a local branch or a branch of origin", async () => {
    await repo.git("branch", "local");
    await repo.git("push", "-q", "origin", "HEAD:refs/heads/remote");
    await create("--branch", "local");
    await create("--branch", "remote");

    await expect(baseOf(wt("local"), "local")).resolves.toBe("1 ");
    await expect(baseOf(wt("remote"), "remote")).resolves.toBe("1 ");
  });

  it("warns and keeps the worktree when git cannot record the base", async () => {
    failGit(
      (args) => args.includes("branch.n.gh-merge-base"),
      "error: could not lock config file\n"
    );

    await expect(create(...NEW)).resolves.toMatchObject({
      code: 0,
      json: {
        status: "created",
        warnings: [
          "pull request base not set: error: could not lock config file",
        ],
      },
    });
    await expect(
      repo.git("-C", wt("n"), "rev-parse", "--abbrev-ref", "HEAD")
    ).resolves.toBe("n\n");
  });

  it("records the issue and the base of a new issue branch", async () => {
    const branch = "feat/42-fix-login-bug";
    await useGithubOrigin(repo);
    fakeTool("gh", () => ({
      stdout: JSON.stringify({
        issueType: null,
        labels: [],
        number: 42,
        state: "OPEN",
        title: "Fix the login bug",
      }),
    }));

    await expect(create("--issue", "42")).resolves.toMatchObject({
      json: { branch, status: "created", warnings: [] },
    });

    const dir = wt("feat-42-fix-login-bug");

    await expect(
      repo.git("-C", dir, "config", "--get", `branch.${branch}.ternIssue`)
    ).resolves.toBe("https://github.com/me/repo/issues/42\n");
    await expect(baseOf(dir, branch)).resolves.toBe("0 main");
  });
});

describe("create without origin: the pull request base", () => {
  const repo = useRepo("plain");

  it("records nothing for a new branch", async () => {
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...NEW);
    const dir = path.join(repo.home, "tern-wt", "worktrees", "repo", "n");

    await expect(baseOf(dir, "n")).resolves.toBe("1 ");
  });
});

describe("create of an ovnfs checkout: the pull request base", () => {
  const repo = useRepo("checkout");

  it("records the base in the git folder of the checkout", async () => {
    const origin = path.join(repo.home, "origin.git");
    await repo.git("init", "-q", "--bare", origin);
    await repo.git("remote", "add", "origin", origin);
    await repo.git("push", "-q", "-u", "origin", "main");
    fakeOvnfs(repo);

    const mount = path.join(
      path.dirname(repo.root),
      "ovnfs",
      "mount",
      "repo-n"
    );

    await expect(
      repo.cli("create", "--repo", repo.root, "--no-tab", ...NEW)
    ).resolves.toMatchObject({
      json: { kind: "checkout", path: mount, status: "created", warnings: [] },
    });
    await expect(baseOf(mount, "n")).resolves.toBe("0 main");
    await expect(baseOf(repo.root, "n")).resolves.toBe("1 ");
  });
});
