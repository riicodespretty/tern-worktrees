import { warnOnCliError } from "@/commands/remove/context.ts";
import type { Options, Context } from "@/commands/remove/context.ts";
import { envVar } from "@/config/paths.ts";
import { CliError, run as runProcess } from "@/core/proc.ts";
import { close, ls, placedUnder, processOf } from "@/tern/tern.ts";
import type {
  BusyBlock,
  PlacedBlock,
  TernProcessSnapshot,
  TernTab,
} from "@/tern/tern.ts";

/** The blocks of the worktree to close: `own`, the block of this `tern-wt remove`, which stays open, and `others`. */
interface Tabs {
  own: number[];
  others: number[];
}

const closeBlocks = async (
  ctx: Context,
  blocks: number[]
): Promise<number[]> => {
  const closed = await Promise.all(
    blocks.map(
      async (block) =>
        await warnOnCliError(
          ctx,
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

const SHELLS = new Set([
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
]);

/**
 * The first process other than this `tern-wt remove` that the shell `pid` of `block` started, for example a job in the background, or null. A failed `pgrep` is `tern_failed`.
 *
 * @param block - The ID of the block, for the error message.
 * @param pid - The process ID of the shell in the block.
 * @returns The first child process other than this `tern-wt remove`, or null when the shell has no such process.
 */
const jobOf = async (
  block: number,
  pid: number
): Promise<BusyBlock["process"] | null> => {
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

/**
 * The process that keeps `block` busy, or null. Idle: no program, or a shell at its prompt that runs no job.
 * A shell is at its prompt with no foreground process, when it holds its own terminal, or when this `tern-wt remove` holds it.
 * A program other than a shell is busy also with no foreground process.
 *
 * @param block - The ID of the block to check.
 * @returns The process that keeps the block busy, or null when the block is idle.
 */
const busyProcess = async (
  block: number,
  { child, foreground }: TernProcessSnapshot
): Promise<BusyBlock["process"] | null> => {
  const atPrompt =
    child !== null &&
    SHELLS.has(child.name) &&
    [undefined, child.pid, process.pid].includes(foreground?.pid);

  return atPrompt ? await jobOf(block, child.pid) : (foreground ?? child);
};

const placeOf = (tab: TernTab | null): string => {
  if (tab === null) {
    return "parked";
  }

  return `in tab ${tab.name === null ? tab.id : JSON.stringify(tab.name)}`;
};

/**
 * Throws `busy_tabs` when a terminal block in `blocks` runs a program or a job other than its idle shell. It does not read a block that is not a terminal.
 *
 * @param blocks - The blocks of the worktree to check.
 */
const guardBusyTabs = async (blocks: PlacedBlock[]): Promise<void> => {
  const terminals = blocks.filter(({ block }) => block.program !== "");

  const found = await Promise.all(
    terminals.map(async (entry) => {
      const busyWith = await busyProcess(
        entry.block.id,
        await processOf(entry.block.id)
      );

      return busyWith === null ? [] : [{ ...entry, process: busyWith }];
    })
  );

  const busy = found.flat();

  if (busy.length === 0) {
    return;
  }

  const described = busy.map(
    ({ block, process, tab }) =>
      `${block.id} ${placeOf(tab)} (${process.name}, pid ${process.pid})`
  );

  const reported: BusyBlock[] = busy.map(
    ({ block, process: { name, pid }, session, tab }) => ({
      block: block.id,
      process: { name, pid },
      session: session?.id ?? null,
      tab: tab?.id ?? null,
    })
  );

  throw new CliError(
    "busy_tabs",
    `Busy blocks: ${described.join(", ")}. Pass --close-busy-tabs to close them after the user agrees`,
    { blocks: reported }
  );
};

/**
 * Reads the blocks of the worktree, none with `--keep-tab`, and throws `busy_tabs` for a busy block unless `--close-busy-tabs`.
 *
 * @param ctx - The state of the removal, with the target folder and the warnings.
 * @param options - The parsed flags and the target of `remove`.
 * @returns The block of this `tern-wt remove` and the other blocks of the worktree.
 */
export const readTabs = async (
  ctx: Context,
  options: Options
): Promise<Tabs> => {
  const blocks = options["keep-tab"]
    ? []
    : await warnOnCliError(ctx, "tabs not closed", [], async () =>
        placedUnder(await ls(), ctx.target)
      );

  const ownPane = envVar("TERN_PANE");

  const own = blocks
    .filter(({ block }) => String(block.id) === ownPane)
    .map(({ block }) => block.id);

  const others = blocks
    .filter(({ block }) => !own.includes(block.id))
    .map(({ block }) => block.id);

  await guardBusyTabs(options["close-busy-tabs"] ? [] : blocks);

  return { others, own };
};

/**
 * Closes the `others` blocks of the worktree. Each block of `own` stays open with a warning, and each block that Tern does not close adds a warning.
 *
 * @param ctx - The state of the removal that collects the warnings.
 * @param tabs - The blocks that {@link readTabs} found.
 * @returns The ids of the closed blocks.
 */
export const closeTabs = async (
  ctx: Context,
  { others, own }: Tabs
): Promise<number[]> => {
  ctx.warnings.push(
    ...own.map(
      (block) => `block ${block} not closed: it runs this tern-wt remove`
    )
  );

  return await closeBlocks(ctx, others);
};
