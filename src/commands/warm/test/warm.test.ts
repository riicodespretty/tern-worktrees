import { existsSync, readdirSync, utimesSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, harnessState, spawned } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

const SECOND_MS = 1000;

describe("warm: the index of the pool worktree", () => {
  const repo = useRepo("origin");

  const pool = () =>
    path.join(repo.home, "tern-wt", "worktrees", ".pool", "repo");

  const gitDir = () => path.join(repo.root, ".git", "worktrees", "repo");

  const sizes = async () => {
    const debug = await repo.git("-C", pool(), "ls-files", "--debug");

    return [...debug.matchAll(/size: (?<size>\d+)/gu)].map((match) =>
      Number(match.groups?.size)
    );
  };

  const ageAtSleep = () => {
    const lockedAtSleep: boolean[] = [];

    harnessState.onSleep = () => {
      const past = new Date(Date.now() - 2 * SECOND_MS);

      const files = readdirSync(pool(), {
        recursive: true,
        withFileTypes: true,
      })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name));

      for (const file of [...files, path.join(gitDir(), "index")]) {
        utimesSync(file, past, past);
      }

      lockedAtSleep.push(existsSync(path.join(gitDir(), "locked")));
    };

    return lockedAtSleep;
  };

  it.each([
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
  ])(
    "%s the pool, waits for the end of the second of the index write while it holds the lock, and refreshes the index",
    async (_name, arrange) => {
      await arrange();
      const lockedAtSleep = ageAtSleep();

      await repo.cli("warm", "--repo", repo.root);

      const listed = await sizes();

      expect({
        lockedAtSleep,
        locked: existsSync(path.join(gitDir(), "locked")),
        smudged: listed.filter((size) => size === 0),
        waits: harnessState.sleeps.map((ms) => ms >= 0 && ms <= SECOND_MS),
      }).toStrictEqual({
        lockedAtSleep: [true],
        locked: false,
        smudged: [],
        waits: [true],
      });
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
