import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { run } from "@/commands/remove/remove.ts";
import type { TernProcess } from "@/tern/tern.ts";

import {
  cliJson,
  git,
  logGitCalls,
  managedPath,
  readLog,
  tempDir,
  ternLog,
  tmpRepo,
  useSandbox,
  writeTernListing,
  writeTernLs,
  writeTernLsRaw,
} from "./helpers.ts";
import type { RepoFixture, Sandbox } from "./helpers.ts";

let repo: RepoFixture;
let sandbox: Sandbox;

const UNUSED_PID = 4_194_305;

const shell: TernProcess = {
  argv: ["/bin/zsh"],
  cwd: "/private/tmp",
  name: "zsh",
  pid: UNUSED_PID,
};

const agent: TernProcess = {
  argv: ["omp"],
  cwd: "/private/tmp",
  name: "19.4.0",
  pid: 42_340,
};

const sleeper: TernProcess = {
  argv: ["sleep", "300"],
  cwd: "/private/tmp",
  name: "sleep",
  pid: 42_985,
};

/**
 * The part of `process` that `busy_tabs` reports: its `name` and its `pid`.
 *
 * @returns An object that holds only the `name` and the `pid` of the process.
 */
const reported = ({
  name,
  pid,
}: TernProcess): Pick<TernProcess, "name" | "pid"> => ({ name, pid });

const writeProcess = (
  block: number,
  foreground: TernProcess | null,
  child: TernProcess | null = shell
): void => {
  writeFileSync(
    path.join(sandbox.ternDir, `process-${block}.json`),
    JSON.stringify({
      child,
      foreground,
      group: foreground?.pid ?? child?.pid ?? null,
      pane: block,
    })
  );
};

const writeProcessRaw = (block: number, body: string): void => {
  writeFileSync(path.join(sandbox.ternDir, `process-${block}.json`), body);
};

let job: ChildProcess | null = null;

/** A real `sh` that runs `sleep` in the background, and that `sleep`, in the form of `tern process`. */
interface BackgroundJob {
  sh: TernProcess;
  sleep: TernProcess;
}

/**
 * Starts a real `sh` that runs `sleep` in the background, as an idle shell with a job does.
 *
 * @returns The `sh` process and its `sleep` process, in the form of `tern process`.
 */
const startBackgroundJob = (): BackgroundJob => {
  job = spawn("/bin/sh", ["-c", "sleep 30 & wait"], {
    detached: true,
    stdio: "ignore",
  });
  const shPid = String(job.pid);
  spawnSync(
    "/bin/sh",
    ["-c", `until pgrep -x -P ${shPid} sleep >/dev/null; do sleep 0.01; done`],
    { timeout: 5000 }
  );

  const sleepPid = Number(
    spawnSync("/usr/bin/pgrep", ["-x", "-P", shPid, "sleep"], {
      encoding: "utf-8",
    }).stdout.trim()
  );

  return {
    sh: { argv: ["sh"], cwd: null, name: "sh", pid: Number(shPid) },
    sleep: { argv: ["sleep"], cwd: null, name: "sleep", pid: sleepPid },
  };
};

const addFeature = async (): Promise<string> => {
  const dir = managedPath("feature-x");
  mkdirSync(path.dirname(dir), { recursive: true });
  await git(
    repo.dir,
    "worktree",
    "add",
    "--quiet",
    "--track",
    "-b",
    "feature/x",
    dir,
    "origin/feature/x"
  );

  return dir;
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

const expectKept = async (dir: string, log: string): Promise<void> => {
  expect(existsSync(dir)).toBeTruthy();
  await expect(
    git(repo.dir, "rev-parse", "--verify", "refs/heads/feature/x")
  ).resolves.toMatch(/\S/u);
  expect(readLog(log).join("\n")).not.toMatch(/worktree remove|branch -D/u);
};

describe("remove command", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
    writeTernLs({ work: [] });
  });

  afterEach(() => {
    if (job?.pid !== undefined) {
      process.kill(-job.pid, "SIGKILL");
    }

    job = null;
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
        const { sh, sleep } = startBackgroundJob();
        const dir = await addFeature();
        writeTernLs({ work: [dir] });
        writeProcess(1, foreground(sh), sh);
        await expect(cliJson(["remove", dir])).resolves.toMatchObject({
          error: {
            blocks: [
              { block: 1, process: reported(sleep), session: 1, tab: 1 },
            ],
            code: "busy_tabs",
            message: `Busy blocks: 1 in tab "tab" (sleep, pid ${sleep.pid}). Pass --close-busy-tabs to close them after the user agrees`,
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
