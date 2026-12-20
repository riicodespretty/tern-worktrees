import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, harnessState, spawned } from "@test/harness/tools.ts";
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

describe("warm: the index of the pool worktree", () => {
  const repo = useRepo("origin");

  const pool = () =>
    path.join(repo.home, "tern-wt", "worktrees", ".pool", "repo");

  const gitDir = () => path.join(repo.root, ".git", "worktrees", "repo");

  const poolFiles = () =>
    readdirSync(pool(), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));

  const ageAtSleep = () => {
    const lockedAtSleep: boolean[] = [];

    harnessState.onSleep = () => {
      for (const file of [...poolFiles(), path.join(gitDir(), "index")]) {
        utimesSync(file, AGED, AGED);
      }

      lockedAtSleep.push(existsSync(path.join(gitDir(), "locked")));
    };

    return lockedAtSleep;
  };

  const writes = [
    ["adds", async () => {}],
    [
      "moves",
      async () => {
        await repo.cli("warm", "--repo", repo.root);
        await repo.git("commit", "-q", "--allow-empty", "-m", "next");
        await repo.git("push", "-q", "origin", "main");
        harnessState.sleeps.length = 0;
      },
    ],
  ] as const;

  it.each(writes)(
    "%s the pool, waits for the end of the second of the index write while it holds the lock, and refreshes the index",
    async (_name, arrange) => {
      await arrange();
      const lockedAtSleep = ageAtSleep();
      const hooks = path.join(repo.root, ".git", "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(path.join(hooks, "post-checkout"), HOOK);
      chmodSync(path.join(hooks, "post-checkout"), 0o755);
      const index = path.join(gitDir(), "index");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(WRITTEN.getTime() + LATE_MS);

      await repo.cli("warm", "--repo", repo.root);
      vi.useRealTimers();

      expect({
        lockedAtSleep,
        locked: existsSync(path.join(gitDir(), "locked")),
        racy: poolFiles().filter((file) => secondOf(file) >= secondOf(index)),
        waits: harnessState.sleeps,
      }).toStrictEqual({
        lockedAtSleep: [true],
        locked: false,
        racy: [],
        waits: [SECOND_MS - LATE_MS],
      });
    }
  );

  it.each(writes)(
    "%s the pool and unlocks it when the index settle throws",
    async (_name, arrange) => {
      await arrange();
      harnessState.onSleep = () => {
        throw new Error("settle failed");
      };

      await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject({
        code: 1,
      });
      expect(existsSync(path.join(gitDir(), "locked"))).toBe(false);
    }
  );

  it("keeps the pool when the refresh fails, and a create right after it claims the pool", async () => {
    failGit((args) => args.includes("update-index"), "fatal: busy\n");

    await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject({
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
});
