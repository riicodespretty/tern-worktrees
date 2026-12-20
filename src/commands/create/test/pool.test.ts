import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, fakeOvnfs, fakeTool, spawned } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { gatherCreate } from "@/commands/create/facts.ts";
import { planCreate } from "@/commands/create/plan.ts";
import { loadConfig } from "@/config/config.ts";
import { runPlan } from "@/core/plan.ts";

describe("the pool worktree", () => {
  const repo = useRepo("origin");
  const wtRoot = () => path.join(repo.home, "tern-wt", "worktrees");
  const pool = () => path.join(wtRoot(), ".pool", "repo");

  const at = async (dir: string, ...args: string[]) => {
    const out = await repo.git("-C", dir, ...args);

    return out.trim();
  };

  const warm = async () => await repo.cli("warm", "--repo", repo.root);

  const locked = async () => {
    const listed = await repo.git("worktree", "list", "--porcelain");

    return listed.split("\n").filter((line) => line.startsWith("locked"));
  };

  const pushCommit = async () => {
    await repo.git("commit", "-q", "--allow-empty", "-m", "next");
    await repo.git("push", "-q", "origin", "main");
  };

  it.each([
    ["this process", process.pid],
    ["a process of a different user", 1],
  ])("leaves a pool that a running warm of %s holds", async (_name, pid) => {
    await warm();
    const before = await at(pool(), "rev-parse", "HEAD");
    await pushCommit();
    await repo.git(
      "worktree",
      "lock",
      "--reason",
      `tern-wt warm ${pid}`,
      pool()
    );
    await expect(warm()).resolves.toMatchObject({
      json: { reason: "ready", warmed: pool() },
    });
    await expect(at(pool(), "rev-parse", "HEAD")).resolves.toBe(before);
  });

  it.each([
    ["adds", false],
    ["moves", true],
  ])(
    "holds the lock of this process while it %s the pool",
    async (_name, existing) => {
      if (existing) {
        await warm();
        await pushCommit();
      }

      const held: string[] = [];
      failGit((args) => {
        if (args.includes("unlock")) {
          const gitFile = readFileSync(path.join(pool(), ".git"), "utf-8");
          const admin = gitFile.slice("gitdir: ".length).trim();
          held.push(readFileSync(path.join(admin, "locked"), "utf-8"));
        }

        return false;
      }, "");
      await warm();
      expect(held).toStrictEqual([`tern-wt warm ${process.pid}\n`]);
      await expect(locked()).resolves.toStrictEqual([]);
    }
  );

  it("takes over the lock of a warm that stopped and moves the pool", async () => {
    await warm();
    await pushCommit();
    await repo.git(
      "worktree",
      "lock",
      "--reason",
      "tern-wt warm 99999999",
      pool()
    );
    await expect(warm()).resolves.toMatchObject({
      json: { reason: "updated" },
    });
    await expect(at(pool(), "rev-parse", "HEAD")).resolves.toBe(
      await at(repo.root, "rev-parse", "origin/main")
    );
    await expect(locked()).resolves.toStrictEqual([]);
  });

  it.each([
    [
      "off",
      () => {
        repo.config({ pool: false });
      },
    ],
    [
      "submodules",
      () => {
        writeFileSync(path.join(repo.root, ".gitmodules"), "");
      },
    ],
    [
      "checkout",
      () => {
        fakeOvnfs(repo);
      },
    ],
    [
      "clone",
      () => {
        fakeTool("omp", () => ({
          stdout: JSON.stringify({ "worktree.clone": { value: true } }),
        }));
      },
    ],
  ])("removes the pool when warm gives %s", async (reason, change) => {
    await warm();
    change();
    await expect(warm()).resolves.toMatchObject({
      json: { reason, warmed: null },
    });
    await expect(at(repo.root, "worktree", "list")).resolves.not.toContain(
      pool()
    );
  });

  it("adds with git while a warm writes the pool and its HEAD is not there yet", async () => {
    await warm();
    const gitFile = await at(pool(), "rev-parse", "--git-dir");
    rmSync(path.join(gitFile, "HEAD"));
    await expect(
      repo.cli(
        "create",
        "--repo",
        repo.root,
        "--branch",
        "n",
        "--new",
        "--no-tab"
      )
    ).resolves.toMatchObject({ json: { branch: "n", status: "created" } });
    await expect(
      at(path.join(wtRoot(), "repo", "n"), "status", "--porcelain")
    ).resolves.toBe("");
  });

  it("gives a clean worktree at the new start when the start moves after the facts of a claim", async () => {
    await repo.cli("warm", "--repo", repo.root);
    const config = loadConfig();
    const source = { branch: "n", isNew: true };

    const facts = await gatherCreate(
      { repo: repo.root, source },
      config,
      async () => await Promise.resolve([])
    );

    writeFileSync(path.join(repo.root, "moved.txt"), "moved\n");
    await repo.git("add", "moved.txt");
    await repo.git("commit", "-q", "-m", "moved");
    await repo.git("push", "-q", "origin", "main");
    const created = planCreate({ relocate: false }, config, facts);

    if (created.via !== "git") {
      throw new Error(`a plan of ${created.via}`);
    }

    mkdirSync(path.dirname(facts.target.path), { recursive: true });
    await expect(runPlan(created.plan)).resolves.toMatchObject({
      used: "fallback",
    });
    await expect(at(facts.target.path, "status", "--porcelain")).resolves.toBe(
      ""
    );
    await expect(at(facts.target.path, "rev-parse", "HEAD")).resolves.toBe(
      await at(repo.root, "rev-parse", "origin/main")
    );
    await expect(at(repo.root, "worktree", "list")).resolves.not.toContain(
      pool()
    );
  });

  it.for([
    ["files", ["rev-parse", "HEAD"], 0],
    ["reftable", ["refs", "migrate", "--ref-format=reftable"], 1],
  ] satisfies [string, string[], number][])(
    "claims a pool at the start commit with no switch with the %s ref format, and asks git for its HEAD only when its file names a ref",
    async ([, setup, reads], { skip }) => {
      const formatted = await repo
        .git(...setup)
        .then(() => true)
        .catch(() => false);

      skip(!formatted, "git cannot use this ref format");
      await warm();
      spawned().length = 0;
      await repo.cli(
        "create",
        "--repo",
        repo.root,
        "--branch",
        "n",
        "--new",
        "--no-tab"
      );

      expect({
        head: await at(path.join(wtRoot(), "repo", "n"), "rev-parse", "HEAD"),
        headReads: spawned().filter(
          (call) => call[2] === pool() && call.includes("--verify")
        ).length,
        poolLeft: existsSync(pool()),
        switches: spawned().filter((call) => call.includes("switch")),
      }).toStrictEqual({
        head: await at(repo.root, "rev-parse", "origin/main"),
        headReads: reads,
        poolLeft: false,
        switches: [],
      });
    }
  );
});
