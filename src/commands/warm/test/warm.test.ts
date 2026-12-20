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

import { useRepo } from "@test/harness/repo.ts";
import {
  failGit,
  fakeOvnfs,
  fakeTool,
  harnessState,
  spawned,
} from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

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
        harnessState.sleeps.length = 0;
      },
    ],
  ] as const;

  it.each(writes)(
    "%s the pool, waits for the end of the second of the index write while it holds the lock of this process, and refreshes the index",
    async (_name, reason, arrange) => {
      await arrange();
      const lockAtSleep: string[] = [];

      harnessState.onSleep = () => {
        for (const file of [...poolFiles(), path.join(gitDir(), "index")]) {
          utimesSync(file, AGED, AGED);
        }

        lockAtSleep.push(readFileSync(lockFile(), "utf-8"));
      };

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
        waits: harnessState.sleeps,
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
      harnessState.onSleep = () => {
        throw new Error("settle failed");
      };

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
