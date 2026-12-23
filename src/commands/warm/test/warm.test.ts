import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { exec } from "@test/harness/global-setup.ts";
import { useRepo } from "@test/harness/repo.ts";
import {
  beforeGit,
  clearGitFails,
  failGit,
  fakeOvnfs,
  fakeTool,
  onSleep,
  sleeps,
  spawned,
} from "@test/harness/tools.ts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { useSleeper } from "@/commands/warm/warm.ts";

const SECOND_MS = 1000;
const LATE_MS = 300;
const WRITTEN = new Date(2030, 0, 1);
const AGED = new Date(2001, 0, 1);

const HOOK = `#!/bin/sh
dir="$(git rev-parse --git-dir)"
touch -t 203001010000 "$dir/index"
touch -t 200001010000 "$dir"
`;

const secondOf = (file: string) =>
  Math.floor(statSync(file).mtimeMs / SECOND_MS);

const modeOf = (dir: string) => statSync(dir).mode.toString(8).slice(-3);

const gitCalls = (word: string) =>
  spawned().filter((call) => call[0] === "git" && call.includes(word));

const OTHER = "tern-wt warm 1";

describe("warm", () => {
  const repo = useRepo("origin");
  const ternWt = () => path.join(repo.home, "tern-wt");
  const pool = () => path.join(ternWt(), "worktrees", ".pool", "repo");
  const gitDir = () => path.join(repo.root, ".git", "worktrees", "repo");
  const lockFile = () => path.join(gitDir(), "locked");
  const warm = async () => await repo.cli("warm", "--repo", repo.root);

  const headOf = async (dir: string, ref = "HEAD") => {
    const out = await repo.git("-C", dir, "rev-parse", ref);

    return out.trim();
  };

  const pushCommit = async () => {
    await repo.git("commit", "-q", "--allow-empty", "-m", "next");
    await repo.git("push", "-q", "origin", "main");
  };

  const poolFiles = () =>
    readdirSync(pool(), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));

  const writes = [
    ["adds", "created", async () => {}],
    [
      "moves",
      "updated",
      async () => {
        await warm();
        await pushCommit();
        sleeps().length = 0;
      },
    ],
  ] as const;

  it.each(writes)(
    "%s the pool, waits for the end of the second of the index write while it holds the lock of this process, and refreshes the index",
    async (_name, reason, arrange) => {
      await arrange();
      const lockAtSleep: string[] = [];

      onSleep(() => {
        for (const file of [...poolFiles(), path.join(gitDir(), "index")]) {
          utimesSync(file, AGED, AGED);
        }

        lockAtSleep.push(readFileSync(lockFile(), "utf-8"));
      });

      const hooks = path.join(repo.root, ".git", "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(path.join(hooks, "post-checkout"), HOOK);
      chmodSync(path.join(hooks, "post-checkout"), 0o755);
      const index = path.join(gitDir(), "index");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(WRITTEN.getTime() + LATE_MS);
      const { json } = await warm();
      vi.useRealTimers();

      expect({
        json,
        lockAtSleep,
        head: await headOf(pool()),
        locked: existsSync(lockFile()),
        racy: poolFiles().filter((file) => secondOf(file) >= secondOf(index)),
        waits: sleeps(),
      }).toStrictEqual({
        head: await headOf(repo.root, "origin/main"),
        json: { reason, warmed: pool() },
        lockAtSleep: [`tern-wt warm ${process.pid}\n`],
        locked: false,
        racy: [],
        waits: [SECOND_MS - LATE_MS],
      });
    }
  );

  it.each(writes)(
    "%s the pool and unlocks it when the index settle throws",
    async (_name, _reason, arrange) => {
      await arrange();
      onSleep(() => {
        throw new Error("settle failed");
      });

      await expect(warm()).resolves.toMatchObject({ code: 1 });
      expect(existsSync(lockFile())).toBeFalsy();
    }
  );

  it("keeps the pool when the refresh fails, and a create right after it claims the pool", async () => {
    failGit((args) => args.includes("update-index"), "fatal: busy\n");

    await expect(warm()).resolves.toMatchObject({
      json: { reason: "created", warmed: pool() },
    });
    await expect(
      repo.cli(
        "create",
        "--repo",
        repo.root,
        "--branch",
        "b",
        "--new",
        "--no-tab"
      )
    ).resolves.toMatchObject({ code: 0 });
    expect(spawned().filter((call) => call.includes("move"))).toHaveLength(1);
  });

  it("makes the pool at origin/HEAD when HEAD has a commit that is not pushed, in a tern-wt folder of mode 700", async () => {
    rmSync(ternWt(), { recursive: true });
    await repo.git("commit", "-q", "--allow-empty", "-m", "local");
    await warm();

    await expect(headOf(pool())).resolves.toBe(
      await headOf(repo.root, "origin/HEAD")
    );
    expect(modeOf(ternWt())).toBe("700");
  });

  it.each([
    [
      "a running warm of this process",
      { reason: "ready" },
      ["--reason", `tern-wt warm ${process.pid}`],
    ],
    [
      "a running warm of a different user",
      { reason: "ready" },
      ["--reason", "tern-wt warm 1"],
    ],
    [
      "a warm that stopped",
      { reason: "updated" },
      ["--reason", "tern-wt warm 99999999"],
    ],
    ["a lock that is no warm", { error: { code: "git_failed" } }, []],
  ])("with the lock of %s, gives %j", async (_name, json, why) => {
    await warm();
    const before = await headOf(pool());
    await pushCommit();
    await repo.git("worktree", "lock", ...why, pool());
    const moved = "reason" in json && json.reason === "updated";

    await expect(warm()).resolves.toMatchObject({ json });
    await expect(headOf(pool())).resolves.toBe(
      moved ? await headOf(repo.root, "origin/main") : before
    );
    expect(existsSync(lockFile())).toBe(!moved);
  });

  it.each([
    [
      "adds",
      "add",
      async () => {},
      (commit: string) => [
        "add",
        "--lock",
        "--reason",
        OTHER,
        "--detach",
        pool(),
        commit,
      ],
    ],
    [
      "moves",
      "lock",
      async () => {
        await warm();
        await pushCommit();
      },
      () => ["lock", "--reason", OTHER, pool()],
    ],
  ])(
    "gives ready and keeps the lock of a running warm that %s the pool between the checks and the write of this warm",
    async (_name, word, arrange, other) => {
      await arrange();
      spawned().length = 0;
      const commit = await headOf(repo.root, "origin/HEAD");
      beforeGit(
        (args) => args.includes("worktree") && args.includes(word),
        async () => {
          await repo.git("worktree", ...other(commit));
        }
      );

      await expect(warm()).resolves.toMatchObject({
        code: 0,
        json: { reason: "ready", warmed: pool() },
      });
      expect(readFileSync(lockFile(), "utf-8")).toBe(`${OTHER}\n`);
      expect(gitCalls("unlock")).toStrictEqual([]);
    }
  );

  it("fails with the error of its own failed add, unlocks nothing, and the next warm adds the pool without --force", async () => {
    failGit((args) => args.includes("add"), "fatal: no space\n");

    await expect(warm()).resolves.toMatchObject({
      code: 1,
      json: { error: { code: "git_failed", message: "fatal: no space" } },
    });
    expect(gitCalls("unlock")).toStrictEqual([]);

    clearGitFails();

    await expect(warm()).resolves.toMatchObject({
      json: { reason: "created", warmed: pool() },
    });
    expect(
      gitCalls("add").map((call) => call.includes("--force"))
    ).toStrictEqual([false, false]);
  });

  it("fails with the error of its failed add when the current folder holds a null/locked file with a running warm", async () => {
    mkdirSync(path.join(repo.home, "null"));
    writeFileSync(
      path.join(repo.home, "null", "locked"),
      `tern-wt warm ${process.pid}\n`
    );
    mkdirSync(path.join(ternWt(), "worktrees"), { recursive: true });
    mkdirSync(path.dirname(pool()), { mode: 0o500 });

    const result = await exec("tern-wt", ["warm", "--repo", repo.root], {
      cwd: repo.home,
      env: process.env,
    });

    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: "git_failed" },
    });
  });

  it("fails with git_failed when the pool has no .git file after its add", async () => {
    const hook = path.join(repo.root, ".git", "hooks", "post-checkout");
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\nrm .git\n", { mode: 0o755 });

    await expect(warm()).resolves.toMatchObject({
      code: 1,
      json: {
        error: {
          code: "git_failed",
          message: `${pool()} is not a linked worktree`,
          path: pool(),
        },
      },
    });
  });

  it("passes --force to git worktree add when git keeps the record of a pool folder that is gone", async () => {
    await warm();
    rmSync(pool(), { recursive: true });
    spawned().length = 0;

    await expect(warm()).resolves.toMatchObject({
      json: { reason: "created", warmed: pool() },
    });
    expect(gitCalls("add")[0]).toContain("--force");
    expect(existsSync(lockFile())).toBeFalsy();
  });

  it.each([
    [
      "off",
      true,
      () => {
        repo.config({ pool: false });
      },
    ],
    [
      "submodules",
      false,
      () => {
        writeFileSync(path.join(repo.root, ".gitmodules"), "");
      },
    ],
    [
      "checkout",
      false,
      () => {
        fakeOvnfs(repo);
      },
    ],
    [
      "clone",
      false,
      () => {
        fakeTool("omp", () => ({
          stdout: JSON.stringify({ "worktree.clone": { value: true } }),
        }));
      },
    ],
  ])(
    "gives %s and leaves no pool worktree",
    async (reason, earlier, change) => {
      if (earlier) {
        await warm();
      }

      change();

      await expect(warm()).resolves.toMatchObject({
        json: { reason, warmed: null },
      });
      await expect(
        repo.git("worktree", "list", "--porcelain")
      ).resolves.not.toContain(pool());
    }
  );

  it("refuses a call without --repo", async () => {
    await expect(repo.cli("warm")).resolves.toMatchObject({
      code: 1,
      json: { error: { code: "bad_args", message: "--repo is required" } },
    });
  });

  it("replaces and puts back the wait function through useSleeper", async () => {
    const customWaits: number[] = [];

    const restore = useSleeper(async (ms) => {
      customWaits.push(ms);
      await Promise.resolve();
    });

    onTestFinished(restore);
    await warm();
    restore();
    await pushCommit();
    await warm();

    expect(customWaits).toHaveLength(1);
    expect(sleeps()).toHaveLength(1);
  });
});

describe("warm without origin", () => {
  const repo = useRepo("plain");

  it("makes the pool at the HEAD of the main checkout", async () => {
    await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject({
      json: { reason: "created" },
    });

    const dir = path.join(repo.home, "tern-wt", "worktrees", ".pool", "repo");

    await expect(repo.git("-C", dir, "rev-parse", "HEAD")).resolves.toBe(
      await repo.git("rev-parse", "HEAD")
    );
  });
});
