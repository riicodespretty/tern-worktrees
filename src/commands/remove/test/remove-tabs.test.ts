import { existsSync } from "node:fs";
import path from "node:path";

import { contract, useRepo } from "@test/harness/repo.ts";
import type { Answer } from "@test/harness/tools.ts";
import { failGit, fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { closeTabs, readTabs } from "@/commands/remove/tabs.ts";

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

const zsh = { name: "zsh", pid: 30 };
const bun = { name: "bun", pid: process.pid };
const DIR = "/w/repo/b";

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

const block = (id: number, program = "zsh", cwd = DIR) => ({
  cwd,
  id,
  program,
  title: "",
});

const listing = (parked: boolean) => ({
  detached: parked ? [block(5), block(6, "zsh", "/w/repo")] : undefined,
  sessions: [
    {
      id: 1,
      name: "s",
      tabs: [
        { blocks: [block(2), block(3, "")], id: 10, name: "feature tab" },
        { blocks: [block(4, "zsh", `${DIR}/src`)], id: 11, name: null },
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

const busy = (id: number, [name, pid]: [string, number], tab = 10) => ({
  described: `${id} in tab ${tab === 10 ? '"feature tab"' : tab} (${name}, pid ${pid})`,
  reported: { block: id, process: { name, pid }, session: 1, tab },
});

const inspectFailed = (cause: string) => ({
  code: "tern_failed",
  message: `Cannot inspect block 2: ${cause}`,
});

describe(readTabs, () => {
  useRepo("plain");

  it("finds the busy terminal blocks of tabs and parked panes in the folder, and asks pgrep for the jobs of a shell at its prompt", async () => {
    const tern = useTern({
      2: snapshot({ cwd: "/w", name: "vim", pid: 20 }),
      4: snapshot(zsh, { name: "less", pid: 41 }),
      5: snapshot(null, { name: "top", pid: 50 }),
    });

    const pgrep = fakeTool("pgrep", () => ({ status: 1 }));

    await expect(readTabs(DIR, false, false)).resolves.toStrictEqual({
      busy: [
        busy(2, ["vim", 20]),
        busy(4, ["less", 41], 11),
        {
          described: "5 parked (top, pid 50)",
          reported: {
            block: 5,
            process: { name: "top", pid: 50 },
            session: null,
            tab: null,
          },
        },
      ],
      others: [2, 3, 4, 5],
      own: [],
      warnings: [],
    });
    expect({
      inspected: tern.calls.filter(([verb]) => verb === "process").length,
      pgrep: pgrep.calls,
    }).toStrictEqual({ inspected: 3, pgrep: [] });
  });

  it.each([
    [
      "the job of a shell",
      snapshot(zsh),
      "77 npm run dev\n",
      [busy(2, ["npm run dev", 77])],
    ],
    ["a shell with no job", snapshot(zsh), null, []],
    ["a shell that holds its terminal", snapshot(zsh, zsh), null, []],
    [
      "a shell that runs this remove",
      snapshot(zsh, bun),
      `${process.pid} bun\n`,
      [],
    ],
  ])("reads %s", async (_name, answer, jobs, expected) => {
    useTern({ 2: answer });

    const pgrep = fakeTool("pgrep", () =>
      jobs === null ? { status: 1 } : { stdout: jobs }
    );

    const tabs = await readTabs(DIR, false, false);

    expect({ busy: tabs.busy, pgrep: pgrep.calls[0] }).toStrictEqual({
      busy: expected,
      pgrep: ["-l", "-P", "30"],
    });
  });

  it.each([
    [
      "a failed pgrep",
      snapshot(zsh),
      inspectFailed("pgrep exited 2: pgrep: bad"),
    ],
    [
      "a process snapshot of a different shape",
      { stdout: '{"child":3}' },
      inspectFailed("Invalid Tern process snapshot"),
    ],
  ])("fails with tern_failed for %s", async (_name, answer, error) => {
    useTern({ 2: answer });
    fakeTool("pgrep", () => ({ status: 2, stderr: "pgrep: bad\n" }));

    await expect(readTabs(DIR, false, false)).rejects.toMatchObject(error);
  });

  it("takes each known shell at its prompt with no job as idle", async () => {
    fakeTool("tern", (args) =>
      args[0] === "ls"
        ? {
            stdout: JSON.stringify({
              sessions: [
                {
                  id: 1,
                  name: "s",
                  tabs: [
                    {
                      blocks: SHELLS.map((_name, index) => block(index + 20)),
                      id: 10,
                      name: "t",
                    },
                  ],
                },
              ],
            }),
          }
        : snapshot({ name: SHELLS[Number(args[1]) - 20], pid: 30 })
    );
    fakeTool("pgrep", () => ({ status: 1 }));
    const tabs = await readTabs(DIR, false, false);

    expect(tabs.busy).toStrictEqual([]);
  });

  it("inspects no block with closeBusy, keeps the pane of this remove apart, and reads a listing with no parked pane", async () => {
    vi.stubEnv("TERN_PANE", "4");

    const tern = useTern(
      { 2: snapshot({ name: "vim", pid: 20 }) },
      { parked: false }
    );

    await expect(readTabs(DIR, false, true)).resolves.toStrictEqual({
      busy: [],
      others: [2, 3],
      own: [4],
      warnings: [],
    });
    expect(tern.calls).toStrictEqual([["ls", "--json"]]);
  });

  it("gives no block and a warning when Tern cannot list the blocks, and starts no Tern with keepTab", async () => {
    const tern = fakeTool("tern", () => ({ status: 1, stderr: "no daemon\n" }));
    const empty = { busy: [], others: [], own: [] };

    await expect(readTabs(DIR, false, false)).resolves.toStrictEqual({
      ...empty,
      warnings: ["tabs not closed: no daemon"],
    });

    tern.calls.length = 0;

    await expect(readTabs(DIR, true, false)).resolves.toStrictEqual({
      ...empty,
      warnings: [],
    });
    expect(tern.calls).toStrictEqual([]);
  });
});

describe(closeTabs, () => {
  useRepo("plain");

  it("closes the other blocks, keeps the pane of this remove open, and warns for each block that it does not close", async () => {
    const tern = useTern({}, { closeFails: "4" });
    const warnings: string[] = [];

    await expect(
      closeTabs({ others: [2, 3, 4], own: [5] }, warnings)
    ).resolves.toStrictEqual([2, 3]);
    expect({
      closed: tern.calls,
      warnings,
    }).toStrictEqual({
      closed: [2, 3, 4].map((id) => ["close", String(id), "--json"]),
      warnings: [
        "block 5 not closed: it runs this tern-wt remove",
        "block 4 not closed: no such block",
      ],
    });
  });
});

describe("remove: tabs", () => {
  const repo = useRepo("origin");

  const worktree = () =>
    path.join(repo.home, "tern-wt", "worktrees", "repo", "feature-x");

  const useTab = (busyWith: Proc | null = null) => {
    const tab = {
      blocks: [block(2, "zsh", worktree()), block(3, "zsh", worktree())],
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

      return args[0] === "close" ? {} : snapshot(busyWith ?? zsh);
    });
    fakeTool("pgrep", () => ({ status: 1 }));
  };

  it("gives the contract fixture remove-deleted for two idle blocks in the worktree", async () => {
    await repo.git("worktree", "add", "-q", "-b", "feature/x", worktree());
    useTab();
    const { json } = await repo.cli("remove", worktree());

    expect(json).toStrictEqual(
      contract("remove-deleted", { repo: repo.root, worktree: worktree() })
    );
  });

  it("refuses a busy block without --close-busy-tabs, and keeps the worktree", async () => {
    await repo.git("worktree", "add", "-q", "-b", "b", worktree());
    useTab({ name: "vim", pid: 20 });
    const { json } = await repo.cli("remove", worktree());

    expect({ json, kept: existsSync(worktree()) }).toMatchObject({
      json: { error: { code: "busy_tabs" } },
      kept: true,
    });
  });

  it("closes a busy block with --close-busy-tabs, and puts the warnings of the network merge check after the warnings of the tab close", async () => {
    vi.stubEnv("TERN_PANE", "3");
    useTab({ name: "vim", pid: 20 });
    await repo.git("worktree", "add", "-q", "-b", "b", worktree());
    await repo.git(
      "-C",
      worktree(),
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "b"
    );
    failGit((args) => args.includes("fetch"), "fatal: offline\n");

    const { json } = await repo.cli("remove", worktree(), "--close-busy-tabs");

    expect(json).toMatchObject({
      closedBlocks: [2],
      warnings: [
        "kept local branch b: not merged",
        "block 3 not closed: it runs this tern-wt remove",
        "fetch failed: fatal: offline",
      ],
    });
  });
});
