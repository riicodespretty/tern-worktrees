import { rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { describe, expect, it } from "vite-plus/test";

import { ternWtHome } from "@/config/paths/paths.ts";
import { relocate } from "@/worktree/relocate.ts";
import { guardCheckoutToFinish, readWork } from "@/worktree/work-to-lose.ts";

const MODE_SPAN = 0o1000;
const OCTAL = 8;

describe("work to lose in a worktree with a submodule", () => {
  const repo = useRepo("submodule");
  const sub = () => path.join(repo.root, "sub");

  const clean = {
    blocking: [],
    carried: [],
    changes: [],
    fetchWarning: null,
  };

  it("does not count the commits of a submodule that the main checkout records, and carries no ignored file for a teardown", async () => {
    writeFileSync(path.join(repo.root, "debug.log"), "x\n");
    await repo.git("-C", sub(), "commit", "-q", "--allow-empty", "-m", "s2");
    await repo.git("add", "sub");
    await repo.git("commit", "-q", "-m", "bump");

    await expect(
      readWork(repo.root, "linked", repo.root, [])
    ).resolves.toStrictEqual({ ...clean, links: ["sub"] });
  });

  it("counts each commit of a branch named null in a submodule that the main checkout does not record", async () => {
    await repo.git("-C", sub(), "switch", "-q", "-c", "null");
    await repo.git("-C", sub(), "commit", "-q", "--allow-empty", "-m", "n");
    await repo.git("-C", sub(), "switch", "-q", "-");
    const own = await repo.git("-C", sub(), "rev-parse", "--short", "null");
    const main = path.join(repo.home, "main");
    await repo.git("init", "-q", main);
    await repo.git("-C", main, "commit", "-q", "--allow-empty", "-m", "m");

    await expect(
      readWork(repo.root, "linked", main, [])
    ).resolves.toStrictEqual({
      ...clean,
      changes: [`sub: unpushed ${own.trim()}`],
      links: ["sub"],
    });
  });

  it("counts a changed file and a commit that only the submodule holds, and the moved submodule", async () => {
    writeFileSync(path.join(sub(), "new.txt"), "new");
    await repo.git("-C", sub(), "commit", "-q", "--allow-empty", "-m", "mine");
    const own = await repo.git("-C", sub(), "rev-parse", "--short", "HEAD");

    await expect(
      readWork(repo.root, "linked", repo.root, [])
    ).resolves.toStrictEqual({
      ...clean,
      changes: [" M sub", "sub: ?? new.txt", `sub: unpushed ${own.trim()}`],
      links: ["sub"],
    });
  });

  it("reads no submodule with the top scope", async () => {
    await expect(
      readWork(repo.root, "linked", repo.root, [], "top")
    ).resolves.toStrictEqual({ ...clean, links: [] });
  });

  it("refuses to finish a checkout with a change, with the operation in the message", async () => {
    writeFileSync(path.join(repo.root, "new.txt"), "x\n");

    await expect(
      guardCheckoutToFinish(repo.root, repo.root)
    ).rejects.toMatchObject({
      code: "dirty_worktree",
      message: `${repo.root} has work that finishing it would lose`,
    });
  });
});

describe(relocate, () => {
  const repo = useRepo("plain");

  it("makes a missing tern-wt folder with mode 700 when it moves a worktree into it", async () => {
    const existing = path.join(repo.home, "elsewhere", "feat");
    await repo.git("worktree", "add", "-q", "-b", "feat", existing);
    rmSync(ternWtHome(), { force: true, recursive: true });
    const target = path.join(ternWtHome(), "worktrees", "repo", "feat");

    const worktree = {
      branch: "feat",
      head: "",
      locked: null,
      main: false,
      path: existing,
      prunable: false,
    };

    await expect(
      relocate(
        { rebuildable: [], root: repo.root },
        { branch: "feat", path: target },
        worktree,
        async () => {}
      )
    ).resolves.toStrictEqual({ carried: [], warnings: [] });
    expect((statSync(ternWtHome()).mode % MODE_SPAN).toString(OCTAL)).toBe(
      "700"
    );
  });
});
