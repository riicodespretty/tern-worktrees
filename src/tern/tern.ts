import { existsSync } from "node:fs";

import { envVar, isUnder } from "@/config/paths.ts";
import { inspectItems } from "@/core/inspection-pool.ts";
import { isJsonObject, isString, isStringList } from "@/core/json.ts";
import { CliError, must, run } from "@/core/proc.ts";
import { repoRoot } from "@/git/layout.ts";
import { isExecutableFile } from "@/omp/omp.ts";
import { sourceDirOf } from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

/** A pane of a Tern tab, as `tern ls --json` prints it. */
export interface TernBlock {
  id: number;
  cwd: string | null;
  title: string;
  /** The program of a terminal. Tern gives an empty string for a block that is not a terminal, for example a browser. */
  program: string;
}

/** A tab of a Tern session. */
export interface TernTab {
  id: number;
  /** Tern lists an unnamed tab with `null`. */
  name: string | null;
  blocks: TernBlock[];
}

/** A Tern session. */
export interface TernSession {
  id: number;
  name: string;
  tabs: TernTab[];
}

/** The output of `tern ls --json`. */
export interface TernListing {
  sessions: TernSession[];
  /** The parked panes, which are in no tab. */
  detached?: TernBlock[];
}

/** A block with the session and tab that hold it. A parked pane has neither. */
export interface PlacedBlock {
  session: TernSession | null;
  tab: TernTab | null;
  block: TernBlock;
}

/** A block in a tab, with the session and tab that hold it. */
export interface TabBlock extends PlacedBlock {
  session: TernSession;
  tab: TernTab;
}

interface CreatedBlock {
  block: number;
}

/** Where the macOS app bundle keeps the Tern binary. */
export const TERN_APP_BIN = "/Applications/Tern.app/Contents/MacOS/tern";

/**
 * The executable that `$TERN_EXE` names, else undefined.
 *
 * @returns The path in `$TERN_EXE` when it names an executable file, else undefined.
 */
const ternExe = (): string | undefined => {
  const exe = envVar("TERN_EXE");

  return isString(exe) && isExecutableFile(exe) ? exe : undefined;
};

/**
 * The Tern binary: `$TERN_BIN`, else `$TERN_EXE` (the `tern` that started the pane) when it names an executable file, else the binary of the app bundle when the bundle is on disk, else `tern` from `PATH`.
 *
 * @param appBin - The path of the Tern binary in the app bundle.
 * @returns The path or the name of the Tern binary to run.
 */
export const ternBin = (appBin: string = TERN_APP_BIN): string =>
  envVar("TERN_BIN") ?? ternExe() ?? (existsSync(appBin) ? appBin : "tern");

const tern = async (args: string[]): Promise<string> =>
  await must([ternBin(), ...args, "--json"], "tern_failed");

/**
 * All sessions, tabs and blocks of the Tern window.
 *
 * @returns The sessions, tabs, blocks and parked panes that `tern ls --json` prints.
 */
export const ls = async (): Promise<TernListing> =>
  // SAFETY: `tern ls --json` prints the TernListing layout.
  JSON.parse(await tern(["ls"])) as TernListing;

/** A process that `tern process --json` reports. */
export interface TernProcess {
  pid: number;
  name: string;
  argv: string[];
  cwd: string | null;
}

/** The program that Tern started in a block (`child`) and the process that holds its terminal (`foreground`). */
export interface TernProcessSnapshot {
  child: TernProcess | null;
  foreground: TernProcess | null;
}

/** A block that `remove` found busy, with its tab, its session, and the name and the `pid` of the process that keeps it busy. A parked pane has no tab and no session. */
export interface BusyBlock {
  block: number;
  tab: number | null;
  session: number | null;
  process: Pick<TernProcess, "name" | "pid">;
}

/** One process of the output of `tern process --json`, before {@link isProcess} checks its fields. */
interface RawProcess {
  argv?: unknown;
  cwd?: unknown;
  name?: unknown;
  pid?: unknown;
}

/** The part of the output of `tern process --json` that `tern-wt` reads. */
interface RawSnapshot {
  child?: unknown;
  foreground?: unknown;
}

const isStringOrNull = (value: unknown): value is string | null =>
  value === null || isString(value);

/**
 * Tells if `raw` has a safe integer `pid`, a string `name`, an array of strings `argv`, and a string or null `cwd`.
 *
 * @param raw - One process from the output of `tern process --json`.
 * @returns True when all fields of `raw` have the types of a `TernProcess`.
 */
const isProcess = (raw: RawProcess): raw is TernProcess =>
  Number.isSafeInteger(raw.pid) &&
  isString(raw.name) &&
  isStringList(raw.argv) &&
  isStringOrNull(raw.cwd);

const isProcessOrNull = (value: unknown): value is TernProcess | null =>
  value === null || (isJsonObject(value) && isProcess(value));

/**
 * Reads what runs in `block` with `tern process <block> --json`. Each failure is `tern_failed` with `Cannot inspect block <block>: <cause>`.
 *
 * @param block - The id of the block to examine.
 * @returns The `child` and the `foreground` process of the block.
 */
export const processOf = async (
  block: number
): Promise<TernProcessSnapshot> => {
  try {
    // SAFETY: `tern process --json` prints an object. JSON of a different type gives no `child` and no `foreground` below.
    const raw = JSON.parse(
      await tern(["process", String(block)])
    ) as RawSnapshot | null;

    const child = raw?.child;
    const foreground = raw?.foreground;

    if (!isProcessOrNull(child) || !isProcessOrNull(foreground)) {
      throw new Error("Invalid Tern process snapshot");
    }

    return { child, foreground };
  } catch (error) {
    // SAFETY: `tern` throws a CliError, `JSON.parse` a SyntaxError, and the check an Error.
    throw new CliError(
      "tern_failed",
      `Cannot inspect block ${block}: ${(error as Error).message}`
    );
  }
};

const newBlock = async (args: string[]): Promise<number> => {
  // SAFETY: `tern new --json` prints the id of the new block in the `block` field.
  const created = JSON.parse(await tern(["new", ...args])) as CreatedBlock;

  return created.block;
};

/**
 * Opens a tab in `session` at `cwd` and returns its block id.
 *
 * @param session - The name of the session that gets the new tab.
 * @param cwd - The folder where the new tab starts.
 * @returns The id of the block of the new tab.
 */
export const newTab = async (session: string, cwd: string): Promise<number> =>
  await newBlock(["tab", session, "--cwd", cwd]);

/**
 * Opens a session named `name` at `cwd` and returns its block id.
 *
 * @param name - The name of the new session.
 * @param cwd - The folder where the new session starts.
 * @returns The id of the block of the new session.
 */
export const newSession = async (name: string, cwd: string): Promise<number> =>
  await newBlock(["session", name, "--cwd", cwd]);

/**
 * Names the tab that holds `block`.
 *
 * @param block - The id of a block in the tab to name.
 * @param name - The new name of the tab.
 */
export const rename = async (block: number, name: string): Promise<void> => {
  await tern(["rename", String(block), name]);
};

/**
 * Shows `block` in all windows.
 *
 * @param block - The id of the block to show.
 */
export const focus = async (block: number): Promise<void> => {
  await tern(["focus", String(block)]);
};

/**
 * Closes `block`.
 *
 * @param block - The id of the block to close.
 */
export const close = async (block: number): Promise<void> => {
  await tern(["close", String(block)]);
};

/**
 * Types `line` and Enter into the shell of `block`. Unlike the other calls, it passes no `--json`, so `tern run` gets only the line to type.
 *
 * @param block - The id of the block with the shell that gets the line.
 * @param line - The text to type into the shell.
 */
export const typeInto = async (block: number, line: string): Promise<void> => {
  await must([ternBin(), "run", String(block), line], "tern_failed");
};

/**
 * Waits a maximum of `seconds` for the shell of `block` to show its prompt. Gives true at the prompt and false on a timeout (exit 124). Throws `tern_failed` on a different exit status.
 *
 * @param block - The id of the block with the shell to wait for.
 * @param seconds - The maximum number of seconds to wait.
 * @returns True when the shell shows its prompt, and false on a timeout.
 */
export const waitForPrompt = async (
  block: number,
  seconds: number
): Promise<boolean> => {
  const bin = ternBin();

  const result = await run([
    bin,
    "wait",
    String(block),
    "--until",
    "prompt",
    "--timeout",
    String(seconds),
  ]);

  if (result.status === 124) {
    return false;
  }

  if (result.status !== 0) {
    throw new CliError(
      "tern_failed",
      result.stderr.trim() || `${bin} exited ${result.status}`
    );
  }

  return true;
};

const tabBlocks = (listing: TernListing): TabBlock[] =>
  listing.sessions.flatMap((session) =>
    session.tabs.flatMap((tab) =>
      tab.blocks.map((block) => ({ block, session, tab }))
    )
  );

const cwdOf = (block: TernBlock): string | null =>
  block.cwd === "" ? null : block.cwd;

const isIn = (dir: string, block: TernBlock): boolean => {
  const cwd = cwdOf(block);

  return cwd !== null && isUnder(cwd, dir);
};

/**
 * All blocks of the tabs of `listing` with a `cwd` that is `dir` or a directory in it.
 *
 * @param listing - The output of `tern ls --json`.
 * @param dir - The folder that holds the `cwd` of each block to find.
 * @returns The blocks of the tabs with a `cwd` in `dir`, each with its session and tab.
 */
export const blocksUnder = (listing: TernListing, dir: string): TabBlock[] =>
  tabBlocks(listing).filter(({ block }) => isIn(dir, block));

/**
 * All blocks of `listing` with a `cwd` that is `dir` or a directory in it: the blocks of the tabs, then the parked panes.
 *
 * @param listing - The output of `tern ls --json`.
 * @param dir - The folder that holds the `cwd` of each block to find.
 * @returns The blocks of the tabs and the parked panes with a `cwd` in `dir`.
 */
export const placedUnder = (
  listing: TernListing,
  dir: string
): PlacedBlock[] => [
  ...blocksUnder(listing, dir),
  ...(listing.detached ?? [])
    .filter((block) => isIn(dir, block))
    .map((block) => ({ block, session: null, tab: null })),
];

/**
 * The first session of `listing` with a block that has its `cwd` in the repository at `root`, or null. A `cwd` in a checkout of `checkouts` counts for the repository
 * of the folder that ovnfs opened the checkout on. It calls `repoRoot` one time for each different `cwd`, not one time for each block, at most 8 at the same time.
 *
 * @param listing - The output of `tern ls --json`.
 * @param root - The root folder of the repository.
 * @param checkouts - The ovnfs checkouts that map a `cwd` to its source folder.
 * @returns The first session with a block in the repository at `root`, or null.
 */
export const sessionForRepo = async (
  listing: TernListing,
  root: string,
  checkouts: readonly OvnfsCheckout[]
): Promise<TernSession | null> => {
  const placed = tabBlocks(listing);
  const cwds = [...new Set(placed.map(({ block }) => cwdOf(block)))];

  const roots = new Map(
    await inspectItems(
      cwds,
      async (cwd) =>
        [
          cwd,
          cwd === null ? null : await repoRoot(sourceDirOf(checkouts, cwd)),
        ] as const
    )
  );

  return (
    placed.find(({ block }) => roots.get(cwdOf(block)) === root)?.session ??
    null
  );
};
