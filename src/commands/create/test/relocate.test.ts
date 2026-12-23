import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";

import { contract, useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useRelocation } from "@/commands/create/test/relocate.fixture.ts";

describe("create: relocation of a worktree elsewhere", () => {
  const repo = useRepo("origin");
  const { create, head, outside, pushBranch, wt } = useRelocation(repo);

  const elsewhere = async (...flags: string[]) =>
    await outside("origin/feature/x", "--track", "-b", "feature/x", ...flags);

  const listed = async () => await repo.git("worktree", "list", "--porcelain");

  beforeEach(async () => {
    await pushBranch("feature/x");
  });

  it.each([
    ["inside", () => path.join(wt("feature-x"), "inner")],
    ["above", () => path.dirname(wt("feature-x"))],
  ])("does not reuse a worktree %s the target path", async (_place, where) => {
    await repo.git(
      "worktree",
      "add",
      "-q",
      "--track",
      "-b",
      "feature/x",
      where(),
      "origin/feature/x"
    );

    await expect(create("--branch", "feature/x")).resolves.toMatchObject({
      json: { error: { code: "worktree_exists_elsewhere", existing: where() } },
    });
  });

  it("refuses a worktree elsewhere without --relocate, and moves it into the root with it", async () => {
    const old = await elsewhere();
    const refused = await create("--branch", "feature/x");

    expect(refused.json).toStrictEqual(
      contract("create-elsewhere", {
        branch: "feature/x",
        existing: old,
        target: wt("feature-x"),
      })
    );
    await expect(
      create("--branch", "feature/x", "--relocate")
    ).resolves.toMatchObject({
      json: { carried: [], owner: "tern", status: "relocated", warnings: [] },
    });
    expect(existsSync(old)).toBeFalsy();
    await expect(head(wt("feature-x"))).resolves.toBe("feature/x");
  });

  it("moves a worktree elsewhere into the omp root", async () => {
    const base = path.join(repo.home, "omp-wt");
    vi.stubEnv("TERN_WT_HOME", "");
    fakeTool("omp", () => ({
      stdout: JSON.stringify({
        "worktree.base": { value: base },
        "worktree.clone": { value: true },
      }),
    }));
    const old = await elsewhere();
    const target = path.join(base, "repo", "feature-x");

    await expect(create("--branch", "feature/x")).resolves.toMatchObject({
      json: {
        error: { code: "worktree_exists_elsewhere", existing: old, target },
      },
    });
    await expect(
      create("--branch", "feature/x", "--relocate")
    ).resolves.toMatchObject({
      json: { path: target, status: "relocated", warnings: [] },
    });
    expect(existsSync(old)).toBeFalsy();
    await expect(head(target)).resolves.toBe("feature/x");
  });

  it("unlocks a locked worktree before the move", async () => {
    const old = await elsewhere("--lock");

    await expect(
      create("--branch", "feature/x", "--relocate")
    ).resolves.toMatchObject({
      json: { status: "relocated", warnings: [] },
    });
    expect(existsSync(old)).toBeFalsy();
    await expect(listed()).resolves.not.toContain("locked");
  });

  it("refuses a relocation onto an existing path and keeps the old worktree", async () => {
    const old = await elsewhere();
    mkdirSync(wt("feature-x"), { recursive: true });

    await expect(
      create("--branch", "feature/x", "--relocate")
    ).resolves.toMatchObject({
      json: { error: { code: "path_conflict" } },
    });
    await expect(head(old)).resolves.toBe("feature/x");
  });

  it("refuses a dangling symbolic link at the target path", async () => {
    mkdirSync(path.dirname(wt("feature-x")), { recursive: true });
    symlinkSync(path.join(repo.home, "gone", "missing"), wt("feature-x"));

    await expect(create("--branch", "feature/x")).resolves.toMatchObject({
      json: { error: { code: "path_conflict", path: wt("feature-x") } },
    });
  });

  it("makes the worktree again when its folder is gone, here or elsewhere, and leaves the stale record of a different branch alone", async () => {
    const old = await elsewhere();
    const unmounted = await outside("main", "-b", "feature/b");
    rmSync(unmounted, { force: true, recursive: true });
    rmSync(old, { force: true, recursive: true });

    await expect(create("--branch", "feature/x")).resolves.toMatchObject({
      json: { status: "created" },
    });

    rmSync(wt("feature-x"), { force: true, recursive: true });

    await expect(create("--branch", "feature/x")).resolves.toMatchObject({
      json: { status: "created" },
    });
    await expect(head(wt("feature-x"))).resolves.toBe("feature/x");

    const records = await listed();

    expect({
      old: records.includes(old),
      unmounted: records.includes(`worktree ${unmounted}\n`),
    }).toStrictEqual({
      old: false,
      unmounted: true,
    });
  });
});
