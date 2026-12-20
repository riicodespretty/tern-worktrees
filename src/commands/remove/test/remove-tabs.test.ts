import { existsSync } from "node:fs";
import path from "node:path";

import { contract, useRepo } from "@test/harness/repo.ts";
import type { Answer } from "@test/harness/tools.ts";
import { failGit, fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

interface Proc {
  name: string;
  pid: number;
  cwd?: string;
}

const proc = ({ cwd, ...named }: Proc) => ({
  argv: [named.name],
  cwd: cwd ?? null,
  ...named,
});

const snapshot = (child: Proc | null, foreground: Proc | null = null) => ({
  stdout: JSON.stringify({
    child: child && proc(child),
    foreground: foreground && proc(foreground),
  }),
});

const bash = snapshot({ name: "bash", pid: 30 });

const SHELLS = [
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
];

const inspectFailed = (cause: string) => ({
  error: { code: "tern_failed", message: `Cannot inspect block 2: ${cause}` },
});

describe("remove: tabs", () => {
  const repo = useRepo("origin");
  const dir = () => path.join(repo.home, "tern-wt", "worktrees", "repo", "b");

  const block = (id: number, program = "zsh", cwd = dir()) => ({
    cwd,
    id,
    program,
    title: "",
  });

  const listing = (parked: boolean) => ({
    detached: parked ? [block(5), block(6, "zsh", repo.root)] : undefined,
    sessions: [
      {
        id: 1,
        name: "s",
        tabs: [
          { blocks: [block(2), block(3, "")], id: 10, name: "feature tab" },
          {
            blocks: [block(4, "zsh", path.join(dir(), "src"))],
            id: 11,
            name: null,
          },
        ],
      },
    ],
  });

  const useTern = (
    processes: Record<string, Answer>,
    { closeFails = "", parked = true } = {}
  ) =>
    fakeTool("tern", (args) => {
      if (args[0] === "ls") {
        return { stdout: JSON.stringify(listing(parked)) };
      }

      if (args[0] === "close") {
        return args[1] === closeFails
          ? { status: 1, stderr: "no such block\n" }
          : {};
      }

      return processes[args[1]] ?? snapshot(null);
    });

  const remove = async (...args: string[]) => {
    await repo.git("worktree", "add", "-q", "-b", "b", dir());
    const run = await repo.cli("remove", dir(), ...args);

    return run.json;
  };

  const removed = (closedBlocks: number[], warnings: string[] = []) => ({
    branch: "b",
    branchDeleted: true,
    branchKept: null,
    removed: dir(),
    repo: repo.root,
    closedBlocks,
    warnings,
  });

  it.each([[[]], [["--force"]]])(
    "refuses busy blocks of tabs and parked panes before any change, with the flags %j",
    async (flags) => {
      useTern({
        2: snapshot({ cwd: "/w", name: "vim", pid: 20 }),
        4: snapshot({ name: "zsh", pid: 40 }, { name: "less", pid: 41 }),
        5: snapshot(null, { name: "top", pid: 50 }),
      });
      fakeTool("pgrep", () => ({ status: 1 }));

      await expect(remove(...flags)).resolves.toStrictEqual({
        error: {
          blocks: [
            {
              block: 2,
              process: { name: "vim", pid: 20 },
              session: 1,
              tab: 10,
            },
            {
              block: 4,
              process: { name: "less", pid: 41 },
              session: 1,
              tab: 11,
            },
            {
              block: 5,
              process: { name: "top", pid: 50 },
              session: null,
              tab: null,
            },
          ],
          code: "busy_tabs",
          message:
            'Busy blocks: 2 in tab "feature tab" (vim, pid 20), 4 in tab 11 (less, pid 41), 5 parked (top, pid 50). Pass --close-busy-tabs to close them after the user agrees',
        },
      });
      expect(existsSync(dir())).toBeTruthy();
    }
  );

  it("puts the warnings of the network merge check of a linked worktree after the warnings of the tab close", async () => {
    vi.stubEnv("TERN_PANE", "5");
    useTern({});
    await repo.git("worktree", "add", "-q", "-b", "b", dir());
    await repo.git("-C", dir(), "commit", "-q", "--allow-empty", "-m", "b");
    failGit((args) => args.includes("fetch"), "fatal: offline\n");

    const { json } = await repo.cli("remove", dir());

    expect(json).toMatchObject({
      warnings: [
        "kept local branch b: not merged",
        "block 5 not closed: it runs this tern-wt remove",
        "fetch failed: fatal: offline",
      ],
    });
  });

  it("takes each known shell at its prompt with no job as idle", async () => {
    const blocks = SHELLS.map((_name, index) => block(index + 20));

    fakeTool("tern", (args) => {
      if (args[0] === "ls") {
        const tab = { blocks, id: 10, name: "t" };

        return {
          stdout: JSON.stringify({
            sessions: [{ id: 1, name: "s", tabs: [tab] }],
          }),
        };
      }

      return args[0] === "close"
        ? {}
        : snapshot({ name: SHELLS[Number(args[1]) - 20], pid: 30 });
    });
    fakeTool("pgrep", () => ({ status: 1 }));

    await expect(remove()).resolves.toStrictEqual(
      removed(blocks.map(({ id }) => id))
    );
  });

  it("gives the contract fixture remove-deleted for two idle blocks in the worktree", async () => {
    const worktree = path.join(path.dirname(dir()), "feature-x");
    await repo.git("worktree", "add", "-q", "-b", "feature/x", worktree);

    const tab = {
      blocks: [block(2, "zsh", worktree), block(3, "zsh", worktree)],
      id: 10,
      name: "t",
    };

    fakeTool("tern", (args) => {
      if (args[0] === "ls") {
        return {
          stdout: JSON.stringify({
            sessions: [{ id: 1, name: "s", tabs: [tab] }],
          }),
        };
      }

      return args[0] === "close" ? {} : bash;
    });
    fakeTool("pgrep", () => ({ status: 1 }));
    const { json } = await repo.cli("remove", worktree);

    expect(json).toStrictEqual(
      contract("remove-deleted", { repo: repo.root, worktree })
    );
  });

  it("closes idle shells and a browser block, keeps the pane of this remove open, and names the job of a shell", async () => {
    vi.stubEnv("TERN_PANE", "5");
    const zsh = { name: "zsh", pid: 30 };

    const tern = useTern({
      2: snapshot(zsh, zsh),
      4: snapshot(zsh, { name: "bun", pid: process.pid }),
      5: snapshot(zsh),
    });

    const pgrep = fakeTool("pgrep", () => ({ stdout: `${process.pid} bun\n` }));

    await expect(remove()).resolves.toStrictEqual(
      removed([2, 3, 4], ["block 5 not closed: it runs this tern-wt remove"])
    );
    expect({
      closed: tern.calls.filter(([verb]) => verb === "close"),
      inspected: tern.calls
        .filter(([verb]) => !["ls", "close"].includes(verb))
        .map(([, id]) => id)
        .toSorted(),
      pgrep: pgrep.calls,
    }).toStrictEqual({
      closed: [
        ["close", "2", "--json"],
        ["close", "3", "--json"],
        ["close", "4", "--json"],
      ],
      inspected: ["2", "4", "5"],
      pgrep: [
        ["-l", "-P", "30"],
        ["-l", "-P", "30"],
        ["-l", "-P", "30"],
      ],
    });
  });

  it.each([
    [
      "a job of a shell makes its block busy",
      bash,
      { stdout: "77 npm run dev\n" },
      {
        error: {
          blocks: [
            {
              block: 2,
              process: { name: "npm run dev", pid: 77 },
              session: 1,
              tab: 10,
            },
          ],
          code: "busy_tabs",
        },
      },
    ],
    [
      "a shell with no job is idle",
      bash,
      { status: 1 },
      { closedBlocks: [2, 3, 4, 5] },
    ],
    [
      "a failed pgrep",
      bash,
      { status: 2, stderr: "pgrep: bad\n" },
      inspectFailed("pgrep exited 2: pgrep: bad"),
    ],
    [
      "a process snapshot of a different shape",
      { stdout: '{"child":3}' },
      {},
      inspectFailed("Invalid Tern process snapshot"),
    ],
  ])("%s", async (_name, process2, answer, expected) => {
    useTern({ 2: process2 });
    fakeTool("pgrep", () => answer);
    await expect(remove()).resolves.toMatchObject(expected);
  });

  it("closes busy blocks with --close-busy-tabs and inspects none, and warns for a block that Tern does not close", async () => {
    const tern = useTern(
      { 2: snapshot({ name: "vim", pid: 20 }) },
      { closeFails: "4" }
    );

    await expect(remove("--close-busy-tabs")).resolves.toStrictEqual(
      removed([2, 3, 5], ["block 4 not closed: no such block"])
    );
    expect(tern.calls.filter(([verb]) => verb === "process")).toStrictEqual([]);
  });

  it("reads a listing with no parked pane", async () => {
    useTern({}, { parked: false });
    await expect(remove()).resolves.toStrictEqual(removed([2, 3, 4]));
  });

  it("removes the worktree with a warning when Tern cannot list the blocks, and starts no Tern with --keep-tab", async () => {
    const tern = fakeTool("tern", () => ({ status: 1, stderr: "no daemon\n" }));
    await expect(remove()).resolves.toStrictEqual(
      removed([], ["tabs not closed: no daemon"])
    );
    await repo.git("worktree", "add", "-q", "-b", "c", dir());
    tern.calls.length = 0;
    await expect(
      repo.cli("remove", dir(), "--keep-tab").then((run) => run.json)
    ).resolves.toMatchObject({ closedBlocks: [] });
    expect(tern.calls).toStrictEqual([]);
  });
});
