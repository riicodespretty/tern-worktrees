import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  logGitCalls,
  prepareRepos,
  ternLog,
  writeTernListing,
  writeTernLs,
  writeTernLsRaw,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/remove/remove.ts";
import {
  addFeature,
  agent,
  expectKept,
  reported,
  setUpRemoval,
  shell,
  writeProcess,
} from "@/commands/remove/test/remove.test-utils.ts";

let repo: RepoFixture;
let sandbox: Sandbox;

const writeProcessRaw = (block: number, body: string) => {
  writeFileSync(path.join(sandbox.ternDir, `process-${block}.json`), body);
};

const worktreeTab = (id: number, cwds: string[], first: number) => ({
  id,
  blocks: cwds.map((cwd, index) => ({
    cwd,
    id: first + index,
    program: "sh",
    title: "sh",
  })),
  name: "worktree",
});

describe("remove command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo, sandbox } = await setUpRemoval());
  });

  describe("busy tabs", () => {
    it("refuses a busy block before it removes the worktree or closes a block", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir, path.join(dir, "src")] });
      writeProcess(2, agent);
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [{ block: 2, process: reported(agent), session: 1, tab: 2 }],
          code: "busy_tabs",
        },
      });
      await expectKept(dir, log);
      const calls = ternLog();
      expect({
        listing: calls[0],
        processes: calls.slice(1).toSorted(),
      }).toStrictEqual({
        listing: "ls --json",
        processes: ["process 1 --json", "process 2 --json"],
      });
    });

    it.each<{ name: string | null; place: string }>([
      { name: "feature tab", place: 'in tab "feature tab"' },
      { name: null, place: "in tab 7" },
    ])("names the tab $name in its message", async ({ name, place }) => {
      const dir = await addFeature();
      writeTernListing({
        sessions: [
          {
            id: 1,
            name: "work",
            tabs: [
              {
                blocks: [{ cwd: dir, id: 1, program: "omp", title: "omp" }],
                id: 7,
                name,
              },
            ],
          },
        ],
      });
      writeProcess(1, agent);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [{ block: 1, process: reported(agent), session: 1, tab: 7 }],
          code: "busy_tabs",
          message: `Busy blocks: 1 ${place} (19.4.0, pid 42340). Pass --close-busy-tabs to close them after the user agrees`,
        },
      });
      expect(existsSync(dir)).toBeTruthy();
    });

    it("reports each busy block of each session", async () => {
      const dir = await addFeature();
      writeTernListing({
        sessions: [
          {
            id: 10,
            name: "work",
            tabs: [worktreeTab(20, [dir, path.join(dir, "src")], 1)],
          },
          {
            id: 11,
            name: "other",
            tabs: [worktreeTab(21, [dir, repo.dir], 3)],
          },
        ],
      });
      const command = { ...agent, argv: ["omp", "--model", "gpt-5"] };
      const other = { ...agent, pid: 42_341 };
      writeProcess(1, command);
      writeProcess(3, other);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [
            { block: 1, process: reported(command), session: 10, tab: 20 },
            { block: 3, process: reported(other), session: 11, tab: 21 },
          ],
          code: "busy_tabs",
          message:
            'Busy blocks: 1 in tab "worktree" (19.4.0, pid 42340), 3 in tab "worktree" (19.4.0, pid 42341). Pass --close-busy-tabs to close them after the user agrees',
        },
      });
      expect(existsSync(dir)).toBeTruthy();
      expect(ternLog()[0]).toBe("ls --json");
      expect(ternLog().slice(1).toSorted()).toStrictEqual([
        "process 1 --json",
        "process 2 --json",
        "process 3 --json",
      ]);
    });

    it("does not let --force pass a busy tab", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, agent);
      writeFileSync(path.join(dir, "draft.txt"), "unfinished work\n");
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir, "--force"])).resolves.toMatchObject({
        error: { code: "busy_tabs" },
      });
      expect(existsSync(path.join(dir, "draft.txt"))).toBeTruthy();
      await expectKept(dir, log);
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    });

    it("removes the worktree and closes the busy blocks with --close-busy-tabs, but does not read or close the block of this tern-wt remove", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir, path.join(dir, "src")] });
      writeProcess(1, agent, agent);
      vi.stubEnv("FAKE_TERN_FAIL", "process");
      vi.stubEnv("FAKE_TERN_GONE_BEFORE_CLOSE", dir);
      vi.stubEnv("TERN_PANE", "1");
      await expect(
        cliJson(["remove", dir, "--close-busy-tabs"])
      ).resolves.toMatchObject({
        closedBlocks: [2],
        removed: dir,
        warnings: ["block 1 not closed: it runs this tern-wt remove"],
      });
      expect(existsSync(dir)).toBeFalsy();
      expect(ternLog()).toStrictEqual(["ls --json", "close 2 --json"]);
    });

    it("does not let --close-busy-tabs pass work to lose", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, agent);
      writeFileSync(path.join(dir, "draft.txt"), "unfinished work\n");
      await expect(
        cliJson(["remove", dir, "--close-busy-tabs"])
      ).resolves.toMatchObject({ error: { code: "dirty_worktree" } });
      expect(existsSync(path.join(dir, "draft.txt"))).toBeTruthy();
      expect(ternLog()).toStrictEqual(["ls --json"]);
    });
  });

  describe("the inspection of a block", () => {
    it("keeps the worktree and its branch when Tern cannot inspect a block", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      vi.stubEnv("FAKE_TERN_FAIL", "process");
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          code: "tern_failed",
          message: "Cannot inspect block 1: fake tern: process failed",
        },
      });
      await expectKept(dir, log);
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    });

    it.each([
      { body: "{", detail: /JSON/u, name: "invalid JSON" },
      {
        body: "1",
        detail: /Invalid Tern process snapshot$/u,
        name: "a number",
      },
      { body: "null", detail: /Invalid Tern process snapshot$/u, name: "null" },
      {
        body: "[]",
        detail: /Invalid Tern process snapshot$/u,
        name: "an array",
      },
      {
        body: JSON.stringify({ foreground: agent }),
        detail: /Invalid Tern process snapshot$/u,
        name: "a snapshot without child",
      },
      {
        body: JSON.stringify({ child: shell }),
        detail: /Invalid Tern process snapshot$/u,
        name: "a snapshot without foreground",
      },
      {
        body: JSON.stringify({ child: shell, foreground: 1 }),
        detail: /Invalid Tern process snapshot$/u,
        name: "a number as foreground",
      },
      {
        body: JSON.stringify({ child: 1, foreground: agent }),
        detail: /Invalid Tern process snapshot$/u,
        name: "a number as child",
      },
      {
        body: JSON.stringify({ child: shell, foreground: [] }),
        detail: /Invalid Tern process snapshot$/u,
        name: "an array as foreground",
      },
      ...[
        { foreground: { argv: ["omp"], cwd: "/tmp", pid: 1 }, name: "no name" },
        { foreground: { ...agent, name: 1 }, name: "a number as name" },
        { foreground: { ...agent, argv: "omp" }, name: "a string as argv" },
        { foreground: { ...agent, argv: [1] }, name: "a number in argv" },
        { foreground: { argv: ["omp"], name: "omp", pid: 1 }, name: "no cwd" },
        { foreground: { ...agent, cwd: 1 }, name: "a number as cwd" },
        { foreground: { cwd: "/tmp", name: "omp", pid: 1 }, name: "no argv" },
        {
          foreground: { argv: ["omp"], cwd: "/tmp", name: "omp" },
          name: "no pid",
        },
        { foreground: { ...agent, pid: "42340" }, name: "a string as pid" },
        { foreground: { ...agent, pid: 1.5 }, name: "a fraction as pid" },
      ].map(({ foreground, name }) => ({
        body: JSON.stringify({ child: shell, foreground }),
        detail: /Invalid Tern process snapshot$/u,
        name: `a foreground with ${name}`,
      })),
      {
        body: JSON.stringify({
          child: { argv: [], cwd: "/tmp", name: "zsh" },
          foreground: agent,
        }),
        detail: /Invalid Tern process snapshot$/u,
        name: "a child with no pid",
      },
    ])(
      "gives tern_failed and removes nothing for $name",
      async ({ body, detail }) => {
        const dir = await addFeature();
        writeTernLs({ work: [dir] });
        writeProcessRaw(1, body);
        const log = await logGitCalls();
        const result = await cliJson(["remove", dir]);
        expect(result).toMatchObject({ error: { code: "tern_failed" } });
        expect(result).toHaveProperty(
          "error.message",
          expect.stringMatching(
            new RegExp(
              `^Cannot inspect block 1: .*${detail.source}`,
              detail.flags
            )
          )
        );
        await expectKept(dir, log);
        expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
      }
    );

    it("accepts a process with a null cwd", async () => {
      const dir = await addFeature();
      const child = { ...shell, cwd: null };
      writeTernLs({ work: [dir] });
      writeProcess(1, child, child);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        closedBlocks: [1],
        removed: dir,
        warnings: [],
      });
    });
  });

  describe("tabs", () => {
    it("leaves the tabs alone and inspects no block under --keep-tab", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, agent);
      vi.stubEnv("FAKE_TERN_FAIL", "process");
      await expect(run([dir, "--keep-tab"])).resolves.toMatchObject({
        closedBlocks: [],
        warnings: [],
      });
      expect(ternLog()).toStrictEqual([]);
      expect(existsSync(dir)).toBeFalsy();
    });

    it("removes the worktree when Tern cannot list the blocks", async () => {
      const dir = await addFeature();
      vi.stubEnv("FAKE_TERN_FAIL", "ls");
      await expect(run([dir])).resolves.toMatchObject({
        closedBlocks: [],
        warnings: ["tabs not closed: fake tern: ls failed"],
      });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("warns for each block that Tern cannot close", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      vi.stubEnv("FAKE_TERN_FAIL", "close");
      await expect(run([dir])).resolves.toMatchObject({
        closedBlocks: [],
        warnings: ["block 1 not closed: fake tern: close failed"],
      });
    });

    it("passes on other errors before it removes anything", async () => {
      const dir = await addFeature();
      writeTernLsRaw("{");
      await expect(run([dir])).rejects.toBeInstanceOf(SyntaxError);
      expect(existsSync(dir)).toBeTruthy();
    });

    it.each<{ flags: string[] }>([{ flags: [] }, { flags: ["--force"] }])(
      "closes each tab after the worktree is gone, with $flags",
      async ({ flags }) => {
        const dir = await addFeature();
        writeTernLs({ work: [dir] });
        vi.stubEnv("FAKE_TERN_GONE_BEFORE_CLOSE", dir);
        await expect(run([dir, ...flags])).resolves.toMatchObject({
          closedBlocks: [1],
          warnings: [],
        });
      }
    );
  });
});
