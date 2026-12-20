import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
  addFeature,
  hasBranch,
  runRemove,
  setUpRemoval,
  startBackgroundJob,
  stopBackgroundJob,
} from "@test/remove.test-utils.ts";
import type { PaneProcess } from "@test/remove.test-utils.ts";
import {
  contract,
  prepareRepos,
  ternLog,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

let repo: RepoFixture;
let sandbox: Sandbox;

const agent: PaneProcess = {
  argv: ["omp"],
  cwd: "/private/tmp",
  name: "19.4.0",
  pid: 42_340,
};

const writeProcess = (block: number, running: PaneProcess) => {
  writeFileSync(
    path.join(sandbox.ternDir, `process-${block}.json`),
    JSON.stringify({
      child: running,
      foreground: running,
      group: running.pid,
      pane: block,
    })
  );
};

describe("tern-wt remove: tabs", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo, sandbox } = await setUpRemoval());
  });

  afterEach(async () => {
    await stopBackgroundJob();
  });

  it.each([[[]], [["--force"]]])(
    "fails with busy_tabs for a pane with a real job in the background, with the flags %j, and removes nothing",
    async (flags) => {
      const { cat, sh } = await startBackgroundJob();
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, sh);
      await expect(runRemove(dir, ...flags)).resolves.toStrictEqual(
        failed(
          "busy_tabs",
          `Busy blocks: 1 in tab "tab" (cat, pid ${cat.pid}). Pass --close-busy-tabs to close them after the user agrees`,
          {
            blocks: [
              {
                block: 1,
                process: { name: "cat", pid: cat.pid },
                session: 1,
                tab: 1,
              },
            ],
          }
        )
      );
      expect(existsSync(dir)).toBeTruthy();
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    }
  );

  it("skips the busy check with --close-busy-tabs, and closes the busy pane", async () => {
    const dir = await addFeature();
    writeTernLs({ work: [dir] });
    writeProcess(1, agent);
    await expect(runRemove(dir, "--close-busy-tabs")).resolves.toMatchObject(
      succeeded({ closedBlocks: [1], removed: dir, warnings: [] })
    );
    expect(existsSync(dir)).toBeFalsy();
    expect(ternLog()).toStrictEqual(["ls --json", "close 1 --json"]);
  });

  it("keeps the dirty_worktree check with --close-busy-tabs", async () => {
    const dir = await addFeature();
    writeTernLs({ work: [dir] });
    writeProcess(1, agent);
    writeFileSync(path.join(dir, "draft.txt"), "unfinished work\n");
    await expect(runRemove(dir, "--close-busy-tabs")).resolves.toMatchObject(
      failed("dirty_worktree", `${dir} has work that removing it would lose`, {
        files: ["?? draft.txt"],
      })
    );
    expect(existsSync(path.join(dir, "draft.txt"))).toBeTruthy();
    expect(ternLog()).toStrictEqual(["ls --json"]);
  });

  it("closes no block and inspects no pane with --keep-tab", async () => {
    const dir = await addFeature();
    writeTernLs({ work: [dir] });
    writeProcess(1, agent);
    await expect(runRemove(dir, "--keep-tab")).resolves.toMatchObject(
      succeeded({ closedBlocks: [], removed: dir, warnings: [] })
    );
    expect(existsSync(dir)).toBeFalsy();
    expect(ternLog()).toStrictEqual([]);
  });

  it("keeps the pane of TERN_PANE open with a warning", async () => {
    const dir = await addFeature();
    writeTernLs({ work: [dir, path.join(dir, "src")] });
    vi.stubEnv("TERN_PANE", "1");
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({
        closedBlocks: [2],
        removed: dir,
        warnings: ["block 1 not closed: it runs this tern-wt remove"],
      })
    );
    expect(ternLog().filter((line) => line.startsWith("close"))).toStrictEqual([
      "close 2 --json",
    ]);
  });

  it.each([[[]], [["--force"]]])(
    "fails with tern_failed when a pane inspection fails, with the flags %j, before a removal",
    async (flags) => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      vi.stubEnv("FAKE_TERN_FAIL", "process");
      await expect(runRemove(dir, ...flags)).resolves.toStrictEqual(
        failed(
          "tern_failed",
          "Cannot inspect block 1: fake tern: process failed"
        )
      );
      expect(existsSync(dir)).toBeTruthy();
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
    }
  );

  it("removes the worktree with the warning tabs not closed: when tern ls fails", async () => {
    const dir = await addFeature();
    vi.stubEnv("FAKE_TERN_FAIL", "ls");
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({
        closedBlocks: [],
        removed: dir,
        warnings: ["tabs not closed: fake tern: ls failed"],
      })
    );
    expect(existsSync(dir)).toBeFalsy();
  });

  it("lists each closed block in closedBlocks and closes it through tern", async () => {
    const dir = await addFeature();
    writeTernLs({ work: [repo.dir, dir, path.join(dir, "src")] });
    await expect(runRemove(dir)).resolves.toStrictEqual(
      succeeded(contract("remove-deleted", { repo: repo.dir, worktree: dir }))
    );
    expect(ternLog().toSorted()).toStrictEqual([
      "close 2 --json",
      "close 3 --json",
      "ls --json",
      "process 2 --json",
      "process 3 --json",
    ]);
  });
});
