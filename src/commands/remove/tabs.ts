import { envVar } from "@/config/paths/paths.ts";
import {
  CliError,
  run as runProcess,
  warnOnCliError,
} from "@/core/proc/proc.ts";
import { close, ls, placedUnder, processOf } from "@/tern/tern.ts";
import type {
  BusyBlock,
  PlacedBlock,
  TernProcessSnapshot,
  TernTab,
} from "@/tern/tern.ts";

/** A busy block: its text in the `busy_tabs` message, and its entry in the `blocks` field of the error. */
export interface Busy {
  described: string;
  reported: BusyBlock;
}

/** The blocks of the worktree. `own` contains the block that runs this `tern-wt remove`, which stays open, and `others` contains the rest. `busy` lists the busy blocks, and `warnings` contains the warnings of the read. */
export interface Tabs {
  own: number[];
  others: number[];
  busy: Busy[];
  warnings: string[];
}

const jobOf = async (block: number, pid: number) => {
  const listed = await runProcess(["pgrep", "-l", "-P", String(pid)]);

  if (listed.status === 1) {
    return null;
  }

  if (listed.status !== 0) {
    throw new CliError(
      "tern_failed",
      `Cannot inspect block ${block}: pgrep exited ${listed.status}: ${listed.stderr.trim()}`
    );
  }

  const jobs = listed.stdout
    .trim()
    .split("\n")
    .map((line) => {
      const gap = line.indexOf(" ");
      const name = line.slice(gap + 1);

      return { name, pid: Number(line.slice(0, gap)) };
    });

  return jobs.find((job) => job.pid !== process.pid) ?? null;
};

const busyProcess = async (
  block: number,
  { child, foreground }: TernProcessSnapshot
) => {
  const shells = [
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

  const atPrompt =
    child !== null &&
    shells.includes(child.name) &&
    [undefined, child.pid, process.pid].includes(foreground?.pid);

  return atPrompt ? await jobOf(block, child.pid) : (foreground ?? child);
};

const placeOf = (tab: TernTab | null) => {
  if (tab === null) {
    return "parked";
  }

  return `in tab ${tab.name === null ? tab.id : JSON.stringify(tab.name)}`;
};

const busyIn = async (blocks: PlacedBlock[]) => {
  const terminals = blocks.filter(({ block }) => block.program !== "");

  const found = await Promise.all(
    terminals.map(async ({ block, session, tab }) => {
      const busyWith = await busyProcess(block.id, await processOf(block.id));

      if (busyWith === null) {
        return [];
      }

      const { name, pid } = busyWith;

      const busy: Busy = {
        described: `${block.id} ${placeOf(tab)} (${name}, pid ${pid})`,
        reported: {
          block: block.id,
          process: { name, pid },
          session: session?.id ?? null,
          tab: tab?.id ?? null,
        },
      };

      return [busy];
    })
  );

  return found.flat();
};

/**
 * Reads the blocks of the worktree at `target`, and finds the busy ones unless `closeBusy` is true. With `keepTab`, it reads no
 * blocks. If `tern ls` fails, it returns no blocks and the warning `tabs not closed: <message>`.
 *
 * The busy check reads only the terminal blocks. A block is idle when it runs no program, or when its shell is at the prompt
 * and has no job. A shell is at its prompt when the terminal has no foreground process, or when the foreground process is the
 * shell itself or this `tern-wt remove`. The job of a shell is the first process that it started other than this
 * `tern-wt remove`, for example a background job. If `pgrep` fails, the check throws `tern_failed`. A program other than a shell
 * is busy even without a foreground process.
 */
export const readTabs = async (
  target: string,
  keepTab: boolean,
  closeBusy: boolean
) => {
  const warnings: string[] = [];

  const blocks = keepTab
    ? []
    : await warnOnCliError(warnings, "tabs not closed", [], async () =>
        placedUnder(await ls(), target)
      );

  const ownPane = envVar("TERN_PANE");
  const ids = blocks.map(({ block }) => block.id);
  const own = ids.filter((id) => String(id) === ownPane);
  const others = ids.filter((id) => !own.includes(id));
  const busy = closeBusy ? [] : await busyIn(blocks);

  return { busy, others, own, warnings } satisfies Tabs;
};

/**
 * Closes the `others` blocks of the worktree. Each block of `own` stays open with a warning, and each block that Tern does not close adds a
 * warning to `warnings`.
 */
export const closeTabs = async (
  { others, own }: Pick<Tabs, "others" | "own">,
  warnings: string[]
) => {
  warnings.push(
    ...own.map(
      (block) => `block ${block} not closed: it runs this tern-wt remove`
    )
  );

  const closed = await Promise.all(
    others.map(
      async (block) =>
        await warnOnCliError(
          warnings,
          `block ${block} not closed`,
          null,
          async () => {
            await close(block);

            return block;
          }
        )
    )
  );

  return closed.filter((block) => block !== null);
};
