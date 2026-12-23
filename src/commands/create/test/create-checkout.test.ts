import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { contract, useRepo } from "@test/harness/repo.ts";
import { failGit, fakeOvnfs, fakeTool, spawned } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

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

    const { calls } = fakeTool("ovnfs", async (args, cwd, input) => {
      reads += args[0] === "ls" ? 1 : 0;
      const stale = args[0] === "ls" && reads === 1;

      return stale ? before : await handler(args, cwd, input);
    });

    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: { path: mount("repo-other"), status: "reused" },
    });
    expect(calls.map(([verb]) => verb)).toStrictEqual(["ls", "new", "ls"]);
  });

  it("opens a new checkout with the one listing of the run and the start commit of the listed worktrees", async () => {
    const ovnfs = fakeOvnfs(repo);

    await expect(create("--branch", "n", "--new")).resolves.toMatchObject({
      json: { path: mount("repo-n"), status: "created" },
    });
    expect(ovnfs.calls.map(([verb]) => verb)).toStrictEqual(["ls", "new"]);

    const main = await repo.git("rev-parse", "main");

    expect(`${ovnfs.calls[1].at(-1)}\n`).toBe(main);
    expect(spawned().filter((call) => call.includes("--verify"))).toStrictEqual(
      []
    );
  });

  it("gives the ovnfs error of a new checkout with no second listing when the name is free", async () => {
    const ovnfs = fakeOvnfs(repo, "new");
    await repo.git("branch", "other");

    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: {
        error: { code: "ovnfs_failed", message: "fake ovnfs: new failed" },
      },
    });
    expect(ovnfs.calls.map(([verb]) => verb)).toStrictEqual(["ls", "new"]);
  });

  it("lists one more time only when ovnfs refuses a name that it does not list", async () => {
    const { handler } = fakeOvnfs(repo);
    const refused = "exists: checkout repo-other already exists";

    const { calls } = fakeTool("ovnfs", async (args, cwd, input) =>
      args[0] === "new"
        ? { status: 1, stderr: refused }
        : await handler(args, cwd, input)
    );

    await repo.git("branch", "other");

    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: { error: { code: "ovnfs_failed", message: refused } },
    });
    expect(calls.map(([verb]) => verb)).toStrictEqual([
      "ls",
      "new",
      "ls",
      "new",
    ]);
  });

  it("refuses a second create of the branch while the first opens its checkout", async () => {
    const { handler } = fakeOvnfs(repo);
    fakeTool("ps", () => ({ stdout: "T\n" }));
    let second: Promise<unknown> | undefined;

    const { calls } = fakeTool("ovnfs", async (args, cwd, input) => {
      if (args[0] === "new" && !second) {
        second = create("--branch", "other");
        await second;
      }

      return await handler(args, cwd, input);
    });

    await repo.git("branch", "other");

    await expect(create("--branch", "other")).resolves.toMatchObject({
      json: { path: mount("repo-other"), status: "created" },
    });
    await expect(second).resolves.toMatchObject({
      json: { error: { code: "path_conflict" } },
    });
    expect(calls.map(([verb]) => verb)).toStrictEqual(["ls", "new", "ls"]);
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

  it("holds the lock of the checkout with the start time of the process while ovnfs opens it", async () => {
    const { handler } = fakeOvnfs(repo);
    fakeTool("ps", () => ({ stdout: "T\n" }));
    const lock = path.join(repo.home, "tern-wt", "locks", "repo-other.lock");
    const held: string[] = [];
    fakeTool("ovnfs", async (args, cwd, input) => {
      if (args[0] === "new") {
        held.push(readFileSync(lock, "utf-8"));
      }

      return await handler(args, cwd, input);
    });
    await repo.git("branch", "other");
    await create("--branch", "other");

    expect(held).toStrictEqual([`${process.pid}\nT`]);
  });

  it("reads the repository of a --repo in a checkout", async () => {
    fakeOvnfs(repo);
    await repo.git("branch", "other");

    await expect(
      repo.cli(
        "create",
        "--repo",
        mount("repo-feature"),
        "--branch",
        "other",
        "--no-tab"
      )
    ).resolves.toMatchObject({
      json: { path: mount("repo-other"), repo: repo.root },
    });
  });

  it("gives not_a_repo for a folder outside a repository while ovnfs lists its checkouts", async () => {
    const { handler } = fakeOvnfs(repo);
    fakeTool("ovnfs", async (args, cwd, input) => {
      await delay(100);

      return await handler(args, cwd, input);
    });
    const outside = path.join(repo.home, "outside");
    mkdirSync(outside);
    failGit(
      (args) => args[1] === outside && args.includes("--show-toplevel"),
      "fatal: not a git repository"
    );

    await expect(
      repo.cli("create", "--repo", outside, "--branch", "x", "--no-tab")
    ).resolves.toMatchObject({
      code: 1,
      json: { error: { code: "not_a_repo" } },
    });
  });

  it("starts a new branch of a checkout that a create left at the start of the main checkout", async () => {
    fakeOvnfs(repo);
    await create("--branch", "n", "--new");
    await repo.git("-C", mount("repo-n"), "switch", "-q", "--detach");
    await repo.git("-C", mount("repo-n"), "branch", "-q", "-D", "n");
    await repo.git("commit", "-q", "--allow-empty", "-m", "next");

    await expect(create("--branch", "n", "--new")).resolves.toMatchObject({
      json: { path: mount("repo-n"), status: "created" },
    });
    await expect(
      repo.git("-C", mount("repo-n"), "rev-parse", "n")
    ).resolves.toBe(await repo.git("rev-parse", "main"));
  });

  it("keeps the branch of a left checkout with commits that its origin start lacks, and warns", async () => {
    fakeOvnfs(repo);
    await repo.git("remote", "add", "origin", path.join(repo.home, "no.git"));
    writeFileSync(
      path.join(repo.root, ".git", "FETCH_HEAD"),
      `0\t\tbranch 'r' of ${path.join(repo.home, "no")}\n`
    );
    await repo.git("update-ref", "refs/remotes/origin/r", "HEAD");
    await repo.git("commit", "-q", "--allow-empty", "-m", "own");
    await create("--branch", "r");
    await repo.git("-C", mount("repo-r"), "switch", "-q", "--detach");
    await repo.git("-C", mount("repo-r"), "branch", "-f", "r", "main");
    const main = await repo.git("rev-parse", "main");
    const tip = main.trim();

    await expect(create("--branch", "r")).resolves.toMatchObject({
      json: {
        status: "created",
        warnings: [
          `branch r not moved to origin/r: its tip ${tip} has commits that origin/r does not hold`,
        ],
      },
    });
  });

  it("runs only gh pr checkout in a checkout of a fork pull request that a create left", async () => {
    fakeOvnfs(repo);
    vi.stubEnv("GIT_SSH_COMMAND", "false");
    await repo.git("remote", "add", "origin", "git@github.com:me/repo.git");
    await repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
    await repo.git("remote", "set-head", "origin", "main");

    const gh = fakeTool("gh", async (args, cwd) => {
      if (args[1] === "view") {
        return {
          stdout: JSON.stringify({
            headRefName: "x",
            isCrossRepository: true,
            number: 7,
          }),
        };
      }

      await repo.git("-C", cwd, "switch", "-q", "-C", "pr-7");

      return {};
    });

    await create("--pr", "7");
    await repo.git("-C", mount("repo-pr-7"), "switch", "-q", "--detach");

    await expect(create("--pr", "7")).resolves.toMatchObject({
      json: { branch: "pr-7", path: mount("repo-pr-7"), status: "created" },
    });
    expect(gh.calls.filter((call) => call[1] === "checkout")).toHaveLength(2);
  });
});
