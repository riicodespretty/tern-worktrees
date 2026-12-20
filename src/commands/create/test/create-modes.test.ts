import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";

import { contract, useRepo } from "@test/harness/repo.ts";
import type { Repo } from "@test/harness/repo.ts";
import type { Answer } from "@test/harness/tools.ts";
import { failGit, fakeOvnfs, fakeTool, spawned } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

const failed = (code: string, message: string) => ({
  code: 1,
  json: { error: { code, message } },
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

const NOTE = { stderr: "note\n" } satisfies Answer;

const pr = (headRefName: string, isCrossRepository: boolean) => ({
  stdout: JSON.stringify({ headRefName, isCrossRepository, number: 7 }),
});

describe("create of a pull request", () => {
  const repo = useRepo("origin");

  const wt = (slug: string) =>
    path.join(repo.home, "tern-wt", "worktrees", "repo", slug);

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...args);

  const fakeGh = (answers: Record<string, Answer>) =>
    fakeTool("gh", async (args, cwd) => {
      const verb = `${args[0]} ${args[1]}`;

      if (verb === "pr checkout" && answers[verb].status === undefined) {
        await repo.git("-C", cwd, "switch", "-q", "-c", args[4]);
      }

      return answers[verb];
    });

  it("makes the worktree of the head branch after a fetch, also with a fresh FETCH_HEAD", async () => {
    await useGithubOrigin(repo);
    await repo.git("push", "-q", "origin", "HEAD:refs/heads/feature");
    await repo.git("fetch", "-q", "origin");
    await repo.git("update-ref", "-d", "refs/remotes/origin/feature");
    await repo.git("push", "-q", "origin", "HEAD:refs/heads/feature");
    const gh = fakeGh({ "pr view": pr("feature", false) });
    await expect(create("--pr", "7")).resolves.toMatchObject({
      json: { branch: "feature", path: wt("feature"), status: "created" },
    });
    expect(gh.calls).toStrictEqual([
      [
        "pr",
        "view",
        "7",
        "--repo",
        "me/repo",
        "--json",
        "number,headRefName,isCrossRepository",
      ],
    ]);
    expect(spawned().filter((call) => call.includes("fetch"))).toHaveLength(1);
  });

  it("checks out a fork pull request as pr-<n>, and removes the worktree when gh pr checkout fails", async () => {
    await useGithubOrigin(repo);
    fakeGh({ "pr checkout": {}, "pr view": pr("x", true) });
    await expect(create("--pr", "7")).resolves.toMatchObject({
      json: { branch: "pr-7", path: wt("pr-7"), status: "created" },
    });
    await expect(
      repo.git("-C", wt("pr-7"), "rev-parse", "--abbrev-ref", "HEAD")
    ).resolves.toBe("pr-7\n");
    fakeGh({
      "pr checkout": { status: 1, stderr: "no fork" },
      "pr view": pr("x", true),
    });
    await repo.git("worktree", "remove", "--force", wt("pr-7"));
    await repo.git("branch", "-D", "pr-7");
    await expect(create("--pr", "7")).resolves.toMatchObject(
      failed("gh_failed", "no fork")
    );
    expect(existsSync(wt("pr-7"))).toBeFalsy();
  });

  it("asks GitHub for the default branch without origin/HEAD, and gives its failure", async () => {
    await useGithubOrigin(repo);
    await repo.git("config", "remote.origin.followRemoteHEAD", "never");
    await repo.git("remote", "set-head", "origin", "-d");

    const gh = fakeGh({
      "pr checkout": {},
      "pr view": pr("x", true),
      "repo view": { stdout: "main\n" },
    });

    await repo.git("branch", "old");
    await create("--branch", "old");
    await create("--branch", "n", "--new");
    await expect(create("--pr", "7")).resolves.toMatchObject({
      json: { branch: "pr-7", status: "created" },
    });
    expect(gh.calls.map((call) => call.slice(0, 2).join(" "))).toStrictEqual([
      "repo view",
      "pr view",
      "repo view",
      "pr checkout",
    ]);
    fakeGh({ "repo view": { status: 1, stderr: "gh down" } });
    await expect(create("--branch", "m", "--new")).resolves.toMatchObject(
      failed("gh_failed", "gh down")
    );
  });

  it("reuses the omp checkout pr-<n> without ompPrHeadRef or with the head branch in it, and makes a worktree for a different one", async () => {
    await useGithubOrigin(repo);
    const ompRoot = path.join(repo.home, "omp-wt");
    vi.stubEnv("TERN_WT_HOME", "");
    fakeTool("omp", () => ({
      stdout: JSON.stringify({ "worktree.base": { value: ompRoot } }),
    }));
    const checkout = path.join(ompRoot, "elsewhere");
    await repo.git("worktree", "add", "-q", "-b", "pr-7", checkout);
    fakeGh({ "pr view": pr("feature", false) });

    const reused = {
      json: { branch: "pr-7", owner: "omp", path: checkout, status: "reused" },
    };

    await expect(create("--pr", "7")).resolves.toMatchObject(reused);
    await repo.git("config", "branch.pr-7.ompPrHeadRef", "feature");
    await expect(create("--pr", "7")).resolves.toMatchObject(reused);
    await repo.git("config", "branch.pr-7.ompPrHeadRef", "other");
    await repo.git("branch", "feature");
    await expect(create("--pr", "7")).resolves.toMatchObject({
      json: { branch: "feature", status: "created" },
    });
  });
});

describe("create in omp clone mode", () => {
  const repo = useRepo("origin");
  const ompRoot = () => path.join(repo.home, "omp-wt");

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...args);

  const useClone = (answer: Answer = NOTE) => {
    vi.stubEnv("TERN_WT_HOME", "");

    return fakeTool("omp", async (args) => {
      if (args[0] === "config") {
        return {
          stdout: JSON.stringify({
            "worktree.base": { value: ompRoot() },
            "worktree.clone": { value: true },
          }),
        };
      }

      if (answer.status === undefined) {
        await repo.git("worktree", "add", "-q", ...args.slice(5));
      }

      return answer;
    });
  };

  it.each([
    ["a new branch", "n", ["--new"], [], "origin/main"],
    ["an origin branch", "o", [], ["--track"], "origin/o"],
  ])(
    "makes %s with git branch and adds it with omp",
    async (_name, branch, flags, track, start) => {
      await repo.git("push", "-q", "origin", "HEAD:refs/heads/o");
      const omp = useClone();
      const dir = path.join(ompRoot(), "repo", branch);
      await expect(create("--branch", branch, ...flags)).resolves.toMatchObject(
        {
          json: {
            branch,
            path: dir,
            status: "created",
            warnings: ["omp: note"],
          },
        }
      );
      expect(omp.calls.at(-1)).toStrictEqual([
        "worktree",
        "add",
        "-q",
        "-C",
        repo.root,
        dir,
        branch,
      ]);
      expect(spawned()).toContainEqual([
        "git",
        "-C",
        repo.root,
        "branch",
        ...track,
        branch,
        start,
      ]);
    }
  );

  it("adds a local branch with omp, and deletes a new branch when omp fails", async () => {
    await repo.git("branch", "local");
    const omp = useClone();
    const dir = path.join(ompRoot(), "repo", "local");
    await create("--branch", "local");
    expect(omp.calls.at(-1)).toStrictEqual([
      "worktree",
      "add",
      "-q",
      "-C",
      repo.root,
      dir,
      "local",
    ]);
    useClone({ status: 1, stderr: "omp broke" });
    await expect(create("--branch", "n", "--new")).resolves.toMatchObject(
      failed("git_failed", "omp broke")
    );
    await expect(repo.git("branch", "--list", "n")).resolves.toBe("");
  });

  it("adds a fork pull request detached with omp, then runs gh pr checkout, and removes it when that fails", async () => {
    await useGithubOrigin(repo);
    const omp = useClone();
    const dir = path.join(ompRoot(), "repo", "pr-7");
    fakeTool("gh", async (args, cwd) => {
      if (args[1] === "view") {
        return pr("x", true);
      }

      await repo.git("-C", cwd, "switch", "-q", "-c", "pr-7");

      return {};
    });
    await expect(create("--pr", "7")).resolves.toMatchObject({
      json: { branch: "pr-7", path: dir },
    });
    expect(omp.calls.at(-1)).toStrictEqual([
      "worktree",
      "add",
      "-q",
      "-C",
      repo.root,
      "--detach",
      dir,
      "origin/main",
    ]);
    await repo.git("worktree", "remove", "--force", dir);
    await repo.git("branch", "-D", "pr-7");
    fakeTool("gh", (args) =>
      args[1] === "view" ? pr("x", true) : { status: 1, stderr: "no" }
    );
    await expect(create("--pr", "7")).resolves.toMatchObject(
      failed("gh_failed", "no")
    );
    expect(existsSync(dir)).toBeFalsy();
    await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject({
      json: { reason: "clone", warmed: null },
    });
  });
});

describe("create of an ovnfs checkout", () => {
  const repo = useRepo("checkout");

  const mount = (name: string) =>
    path.join(path.dirname(repo.root), "ovnfs", "mount", name);

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...args);

  it("reuses the checkout of the branch, opens a new one, and finishes one that a create left", async () => {
    const ovnfs = fakeOvnfs(repo);
    await expect(create("--branch", "feature")).resolves.toMatchObject({
      json: { kind: "checkout", path: mount("repo-feature"), status: "reused" },
    });
    await repo.git("branch", "other");
    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: contract("create-checkout", {
        branch: "other",
        repo: repo.root,
        worktree: mount("repo-other"),
      }),
    });
    await repo.git("-C", mount("repo-other"), "switch", "-q", "--detach");
    ovnfs.calls.length = 0;
    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: { path: mount("repo-other"), status: "created" },
    });
    expect(ovnfs.calls).toStrictEqual([
      ["ls", "--json"],
      ["ls", "--json"],
    ]);
    await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject({
      json: { reason: "checkout" },
    });
  });

  it("reuses the checkout that a create made after this create read the list", async () => {
    const { handler } = fakeOvnfs(repo);
    const before = await handler(["ls", "--json"], repo.root, "");
    await repo.git("branch", "other");
    await create("--branch", "other");
    let reads = 0;
    fakeTool("ovnfs", async (args, cwd, input) => {
      reads += args[0] === "ls" ? 1 : 0;

      return reads === 1 ? before : await handler(args, cwd, input);
    });
    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: { path: mount("repo-other"), status: "reused" },
    });
  });

  it("names the recovery when the branch step fails and ovnfs cannot remove the checkout", async () => {
    fakeOvnfs(repo, "rm");
    await repo.git("branch", "other");
    failGit((args) => args.includes("switch"), "fatal: no switch");
    const run = await create("--branch", "other");
    expect(run.json).toMatchObject({
      error: {
        code: "git_failed",
        message: `fatal: no switch; checkout repo-other not removed: fake ovnfs: rm failed; run create again to finish it, or remove ${mount("repo-other")}`,
      },
    });
  });
});

const listing = (cwd: string) => ({
  sessions: [
    {
      id: 1,
      name: "work",
      tabs: [
        {
          blocks: [{ cwd, id: 3, program: "zsh", title: "" }],
          id: 2,
          name: null,
        },
      ],
    },
  ],
});

const useTern = (ls: Answer, wait: Answer = {}) =>
  fakeTool("tern", (args) => {
    const answers = new Map<string, Answer>([
      ["focus", {}],
      ["ls", ls],
      ["new", { stdout: '{"block":9}' }],
      ["rename", {}],
      ["run", {}],
      ["wait", wait],
    ]);

    return answers.get(args[0]) ?? { status: 1 };
  });

describe("create with a tab", () => {
  const repo = useRepo("origin");
  const dir = () => path.join(repo.home, "tern-wt", "worktrees", "repo", "n");

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--branch", "n", ...args);

  const withSetup = async () => {
    await useGithubOrigin(repo);
    repo.config({ setup: { "me/repo": ["npm ci", "npm test"] } });
  };

  it.each([
    [
      "in the session of the repository",
      listing("ROOT"),
      "work",
      ["tab", "work"],
    ],
    ["in a new session", { sessions: [] }, "repo", ["session", "repo"]],
  ])(
    "opens the tab %s and types the setup line at the prompt",
    async (_name, ls, session, newArgs) => {
      await withSetup();

      const tern = useTern({
        stdout: JSON.stringify(ls).replace("ROOT", repo.root),
      });

      await expect(create("--new")).resolves.toMatchObject({
        json: {
          setup: { line: "npm ci && npm test", typed: true },
          tab: { block: 9, opened: true, session },
          warnings: [],
        },
      });
      expect(tern.calls).toStrictEqual([
        ["ls", "--json"],
        ["new", ...newArgs, "--cwd", dir(), "--json"],
        ["rename", "9", "n", "--json"],
        ["wait", "9", "--until", "prompt", "--timeout", "30"],
        ["run", "9", "npm ci && npm test"],
      ]);
    }
  );

  it.each([
    [
      "the tab was open before",
      "DIR",
      {},
      { block: 3, opened: false, session: "work" },
      "setup not run: the tab was open before",
    ],
    [
      "no prompt shows",
      "/elsewhere",
      { status: 124 },
      { block: 9, opened: true, session: "repo" },
      "setup not run: no shell prompt in 30 s",
    ],
    [
      "wait fails",
      "/elsewhere",
      { status: 2, stderr: "wait broke" },
      { block: 9, opened: true, session: "repo" },
      "setup not run: wait broke",
    ],
    [
      "wait fails without a message",
      "/elsewhere",
      { status: 2 },
      { block: 9, opened: true, session: "repo" },
      "setup not run: TERN exited 2",
    ],
  ])(
    "keeps the worktree and warns when %s",
    async (_name, cwd, wait, tab, warning) => {
      await withSetup();
      useTern(
        { stdout: JSON.stringify(listing(cwd.replace("DIR", dir()))) },
        wait
      );
      await expect(create("--new")).resolves.toMatchObject({
        json: {
          setup: { typed: false },
          warnings: [warning.replace("TERN", String(process.env.TERN_BIN))],
          tab,
        },
      });
    }
  );

  it("warns when Tern fails, gives no setup to a repository without GitHub origin, and passes on other errors", async () => {
    useTern({ status: 1, stderr: "tern down" });
    await expect(create("--new")).resolves.toMatchObject({
      json: {
        setup: null,
        status: "created",
        tab: null,
        warnings: ["tab not opened: tern down"],
      },
    });
    useTern({ stdout: "{" });
    await expect(
      repo.cli("create", "--repo", repo.root, "--branch", "n")
    ).resolves.toMatchObject({
      json: { error: { code: "git_failed" } },
    });
  });

  it("leaves the setup line to the caller with --no-tab, and gives none to a reused worktree", async () => {
    await withSetup();
    await expect(create("--new", "--no-tab")).resolves.toMatchObject({
      json: contract("create-setup-no-tab", {
        branch: "n",
        repo: repo.root,
        worktree: dir(),
      }),
    });
    await expect(create("--no-tab")).resolves.toMatchObject({
      json: { setup: null, status: "reused" },
    });
  });
});
