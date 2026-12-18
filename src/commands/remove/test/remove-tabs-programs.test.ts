import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  fifos,
  logGitCalls,
  tempDir,
  ternLog,
  writeTernListing,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import {
  addFeature,
  agent,
  expectKept,
  reported,
  setUpRemoval,
  shell,
  writeProcess,
} from "@/commands/remove/test/remove.test-utils.ts";
import type { TernProcess } from "@/tern/tern.ts";

let repo: RepoFixture;

const sleeper: TernProcess = {
  argv: ["sleep", "300"],
  cwd: "/private/tmp",
  name: "sleep",
  pid: 42_985,
};

let job: ChildProcess | null = null;

let jobInput: FileHandle | null = null;

/** A real `sh` that runs `cat` in the background, and that `cat`, in the form of `tern process`. */
interface BackgroundJob {
  cat: TernProcess;
  sh: TernProcess;
}

/**
 * Starts a real `sh` that runs `cat` in the background, as an idle shell with a job does. The shell writes the process id of `cat` to a FIFO,
 * and `cat` opens a second FIFO after it starts, so the open of that FIFO for writing returns when `cat` runs.
 *
 * @returns The `sh` process and its `cat` process, in the form of `tern process`.
 */
const startBackgroundJob = async (): Promise<BackgroundJob> => {
  const [input, pid] = fifos("input", "pid");

  job = spawn(
    "/bin/sh",
    ["-c", 'cat "$1" & echo $! > "$2"; wait', "sh", input, pid],
    { detached: true, stdio: "ignore" }
  );

  const catPid = await readFile(pid, "utf-8");
  jobInput = await open(input, "w");

  return {
    cat: { argv: ["cat"], cwd: null, name: "cat", pid: Number(catPid.trim()) },
    sh: { argv: ["sh"], cwd: null, name: "sh", pid: Number(job.pid) },
  };
};

describe("remove command", () => {
  beforeEach(async () => {
    ({ repo } = await setUpRemoval());
  });

  afterEach(async () => {
    if (job?.pid !== undefined) {
      process.kill(-job.pid, "SIGKILL");
    }

    await jobInput?.close();
    job = null;
    jobInput = null;
  });

  describe("idle and busy programs", () => {
    it.each([
      {
        child: shell,
        foreground: null,
        name: "a shell with no foreground process",
      },
      { child: null, foreground: null, name: "no program" },
      {
        child: shell,
        foreground: shell,
        name: "a shell that holds its terminal",
      },
      ...[
        "sh",
        "bash",
        "zsh",
        "fish",
        "dash",
        "ksh",
        "tcsh",
        "csh",
        "nu",
        "pwsh",
        "powershell",
        "cmd.exe",
      ].map((name) => ({
        child: { ...shell, name },
        foreground: { ...shell, name },
        name: `the shell ${name}`,
      })),
    ])(
      "removes a worktree whose tab runs $name",
      async ({ child, foreground }) => {
        const dir = await addFeature();
        writeTernLs({ work: [dir] });
        writeProcess(1, foreground, child);
        await expect(cliJson(["remove", dir])).resolves.toMatchObject({
          closedBlocks: [1],
          removed: dir,
          warnings: [],
        });
        expect(existsSync(dir)).toBeFalsy();
        expect(ternLog()).toStrictEqual([
          "ls --json",
          "process 1 --json",
          "close 1 --json",
        ]);
      }
    );

    it.each([
      {
        busy: { ...shell, pid: 42_322 },
        child: shell,
        foreground: { ...shell, pid: 42_322 },
        name: "a nested shell",
      },
      {
        busy: sleeper,
        child: sleeper,
        foreground: sleeper,
        name: "a program in place of a shell",
      },
      {
        busy: shell,
        child: null,
        foreground: shell,
        name: "a shell that is not the program of the tab",
      },
      {
        busy: agent,
        child: agent,
        foreground: null,
        name: "a program with no foreground process",
      },
      {
        busy: { ...shell, pid: 42_323 },
        child: { ...shell, name: "login" },
        foreground: { ...shell, pid: 42_323 },
        name: "a program that is not a shell under a shell",
      },
    ])("refuses a tab that runs $name", async ({ busy, child, foreground }) => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, foreground, child);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [{ block: 1, process: reported(busy) }],
          code: "busy_tabs",
        },
      });
      expect(existsSync(dir)).toBeTruthy();
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    });

    it("refuses a program other than a shell that holds its own terminal", async () => {
      const dir = await addFeature();
      const program = { ...shell, name: "omp" };
      writeTernLs({ work: [dir] });
      writeProcess(1, program, program);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [{ block: 1, process: reported(program) }],
          code: "busy_tabs",
        },
      });
    });

    it("reports only the name and the pid of a busy process, not its arguments or its folder", async () => {
      const dir = await addFeature();

      const foreground = {
        ...agent,
        argv: ["omp", "--token", "secret"],
        cwd: "/private/secret",
      };

      writeTernLs({ work: [dir] });
      writeProcess(1, foreground, null);
      const result = await cliJson(["remove", dir]);
      expect(result).toStrictEqual({
        error: {
          blocks: [
            {
              block: 1,
              process: { name: "19.4.0", pid: 42_340 },
              session: 1,
              tab: 1,
            },
          ],
          code: "busy_tabs",
          message:
            'Busy blocks: 1 in tab "tab" (19.4.0, pid 42340). Pass --close-busy-tabs to close them after the user agrees',
        },
      });
    });

    it.each([
      {
        foreground: (sh: TernProcess): TernProcess | null => sh,
        name: "holds its terminal",
      },
      {
        foreground: (): TernProcess | null => null,
        name: "has no foreground process",
      },
    ])(
      "refuses an idle shell that $name and runs a job in the background",
      async ({ foreground }) => {
        const { cat, sh } = await startBackgroundJob();
        const dir = await addFeature();
        writeTernLs({ work: [dir] });
        writeProcess(1, foreground(sh), sh);
        await expect(cliJson(["remove", dir])).resolves.toMatchObject({
          error: {
            blocks: [{ block: 1, process: reported(cat), session: 1, tab: 1 }],
            code: "busy_tabs",
            message: `Busy blocks: 1 in tab "tab" (cat, pid ${cat.pid}). Pass --close-busy-tabs to close them after the user agrees`,
          },
        });
        expect(existsSync(dir)).toBeTruthy();
      }
    );

    it("stops with tern_failed when it cannot list the processes of a shell", async () => {
      const fake = tempDir("pgrep");
      writeFileSync(
        path.join(fake, "pgrep"),
        '#!/bin/sh\necho "pgrep: no access" >&2\nexit 3\n',
        { mode: 0o755 }
      );
      vi.stubEnv("PATH", `${fake}:${process.env.PATH ?? ""}`);
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          code: "tern_failed",
          message: "Cannot inspect block 1: pgrep exited 3: pgrep: no access",
        },
      });
      expect(existsSync(dir)).toBeTruthy();
    });

    it("removes the worktree from a shell that runs only this tern-wt remove, and keeps that block open", async () => {
      const fake = tempDir("pgrep");
      writeFileSync(
        path.join(fake, "pgrep"),
        `#!/bin/sh\necho '${process.pid} bun'\n`,
        { mode: 0o755 }
      );
      vi.stubEnv("PATH", `${fake}:${process.env.PATH ?? ""}`);
      const dir = await addFeature();
      writeTernLs({ work: [dir, path.join(dir, "src")] });
      writeProcess(1, {
        argv: ["bun", "src/bin.ts", "remove", dir],
        cwd: dir,
        name: "bun",
        pid: process.pid,
      });
      vi.stubEnv("TERN_PANE", "1");
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        closedBlocks: [2],
        removed: dir,
        warnings: ["block 1 not closed: it runs this tern-wt remove"],
      });
      expect(existsSync(dir)).toBeFalsy();
      const calls = ternLog();
      expect({
        close: calls.at(-1),
        inspected: calls.slice(1, -1).toSorted(),
      }).toStrictEqual({
        close: "close 2 --json",
        inspected: ["process 1 --json", "process 2 --json"],
      });
    });

    it("refuses the block of this tern-wt remove when its shell runs a job besides this tern-wt remove", async () => {
      const fake = tempDir("pgrep");
      writeFileSync(
        path.join(fake, "pgrep"),
        `#!/bin/sh\necho '${process.pid} bun'\necho '4242 sleep'\n`,
        { mode: 0o755 }
      );
      vi.stubEnv("PATH", `${fake}:${process.env.PATH ?? ""}`);
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, {
        argv: ["bun"],
        cwd: dir,
        name: "bun",
        pid: process.pid,
      });
      vi.stubEnv("TERN_PANE", "1");
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [{ block: 1, process: { name: "sleep", pid: 4242 } }],
          code: "busy_tabs",
        },
      });
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses the block of this tern-wt remove when it runs a program other than a shell", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeProcess(1, agent, agent);
      vi.stubEnv("TERN_PANE", "1");
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [{ block: 1, process: reported(agent), session: 1, tab: 1 }],
          code: "busy_tabs",
        },
      });
      await expectKept(dir, log);
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    });
  });

  describe("blocks outside the tabs and blocks that are not terminals", () => {
    it("inspects a terminal and not a browser block, and closes the two", async () => {
      const dir = await addFeature();
      writeTernListing({
        sessions: [
          {
            id: 1,
            name: "work",
            tabs: [
              {
                blocks: [
                  { cwd: dir, id: 1, program: "/bin/zsh", title: "sh" },
                  { cwd: dir, id: 2, program: "", title: "" },
                ],
                id: 3,
                name: null,
              },
            ],
          },
        ],
      });
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        closedBlocks: [1, 2],
        removed: dir,
        warnings: [],
      });
      expect(ternLog().toSorted()).toStrictEqual([
        "close 1 --json",
        "close 2 --json",
        "ls --json",
        "process 1 --json",
      ]);
    });

    it("refuses a busy parked pane, and closes an idle one", async () => {
      const dir = await addFeature();

      const parked = (id: number) => ({
        id,
        cwd: dir,
        program: "/bin/zsh",
        title: "sh",
      });

      writeTernListing({
        detached: [parked(8), parked(9)],
        sessions: [{ id: 1, name: "work", tabs: [] }],
      });
      writeProcess(9, agent);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        error: {
          blocks: [
            { block: 9, process: reported(agent), session: null, tab: null },
          ],
          code: "busy_tabs",
          message:
            "Busy blocks: 9 parked (19.4.0, pid 42340). Pass --close-busy-tabs to close them after the user agrees",
        },
      });
      writeProcess(9, shell);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        closedBlocks: [8, 9],
        removed: dir,
        warnings: [],
      });
    });

    it("leaves out a parked pane in a different folder", async () => {
      const dir = await addFeature();
      writeTernListing({
        detached: [{ cwd: repo.dir, id: 8, program: "/bin/zsh", title: "sh" }],
        sessions: [],
      });
      writeProcess(8, agent);
      await expect(cliJson(["remove", dir])).resolves.toMatchObject({
        closedBlocks: [],
        removed: dir,
        warnings: [],
      });
      expect(ternLog()).toStrictEqual(["ls --json"]);
    });
  });
});
