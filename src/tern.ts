import { existsSync } from 'node:fs';
import { repoRoot } from './git.ts';
import { inspectItems } from './inspection-pool.ts';
import { isJsonObject, isString } from './json.ts';
import { isExecutableFile } from './omp.ts';
import { sourceDirOf } from './ovnfs.ts';
import type { OvnfsCheckout } from './ovnfs.ts';
import { envVar, isUnder } from './paths.ts';
import { CliError, must, run } from './proc.ts';

/** A pane of a Tern tab, as `tern ls --json` prints it. */
export interface TernBlock {
  id: number;
  cwd: string | null;
  title: string;
  /** The program of a terminal. Tern gives an empty string for a block that is not a terminal, for example a browser. */
  program?: string;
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

/** A block with the session and tab that hold it. */
export interface PlacedBlock {
  session: TernSession;
  tab: TernTab;
  block: TernBlock;
}

interface CreatedBlock {
  block: number;
}

/** Where the macOS app bundle keeps the Tern binary. */
export const TERN_APP_BIN = '/Applications/Tern.app/Contents/MacOS/tern';

/** The executable that `$TERN_EXE` names, else undefined. */
const ternExe = (): string | undefined => {
  const exe = envVar('TERN_EXE');
  return isString(exe) && isExecutableFile(exe) ? exe : undefined;
};

/** The Tern binary: `$TERN_BIN`, else `$TERN_EXE` (the `tern` that started the pane) when it names an executable file, else the binary of the app bundle when the bundle is on disk, else `tern` from `PATH`. */
export const ternBin = (appBin: string = TERN_APP_BIN): string => envVar('TERN_BIN') ?? ternExe() ?? (existsSync(appBin) ? appBin : 'tern');

const tern = async (args: string[]): Promise<string> => await must([ternBin(), ...args, '--json'], 'tern_failed');

/** All sessions, tabs and blocks of the Tern window. */
export const ls = async (): Promise<TernListing> =>
  // SAFETY: `tern ls --json` prints the TernListing layout.
  JSON.parse(await tern(['ls'])) as TernListing;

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

/** A block that `remove` found busy, with its tab, its session and the process that keeps it busy. A parked pane has no tab and no session. */
export interface BusyBlock {
  block: number;
  tab: number | null;
  session: number | null;
  process: TernProcess;
}

interface RawProcess {
  argv?: unknown;
  cwd?: unknown;
  name?: unknown;
  pid?: unknown;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters
const parseProcess = (value: unknown): TernProcess | null => {
  if (value === null) {
    return null;
  }
  if (!isJsonObject(value)) {
    throw new Error('Tern process must be an object');
  }
  // SAFETY: the object can be without some fields. The code checks each value before it uses it.
  const raw = value as RawProcess;
  if (
    // oxlint-disable-next-line sonarjs/expression-complexity
    !Number.isSafeInteger(raw.pid) ||
    !isString(raw.name) ||
    !Array.isArray(raw.argv) ||
    !raw.argv.every(isString) ||
    !(raw.cwd === null || isString(raw.cwd))
  ) {
    throw new Error('Invalid Tern process');
  }
  // SAFETY: `Number.isSafeInteger` gave true, so `pid` is a number.
  return { argv: raw.argv, cwd: raw.cwd, name: raw.name, pid: raw.pid as number };
};

// oxlint-disable-next-line anti-slop/no-unknown-parameters
const parseSnapshot = (value: unknown): TernProcessSnapshot => {
  if (!isJsonObject(value)) {
    throw new Error('Tern process snapshot must be an object');
  }
  if (!('child' in value) || !('foreground' in value)) {
    throw new Error('Invalid Tern process snapshot');
  }
  return { child: parseProcess(value.child), foreground: parseProcess(value.foreground) };
};

/** Reads what runs in `block` with `tern process <block> --json`. Each failure is `tern_failed` with `Cannot inspect block <block>: <cause>`. */
export const processOf = async (block: number): Promise<TernProcessSnapshot> => {
  try {
    return parseSnapshot(JSON.parse(await tern(['process', String(block)])));
  } catch (error) {
    throw new CliError('tern_failed', `Cannot inspect block ${block}: ${String(error)}`);
  }
};

const newBlock = async (args: string[]): Promise<number> => {
  // SAFETY: `tern new --json` prints the id of the new block in the `block` field.
  const created = JSON.parse(await tern(['new', ...args])) as CreatedBlock;
  return created.block;
};

/** Opens a tab in `session` at `cwd` and returns its block id. */
export const newTab = async (session: string, cwd: string): Promise<number> => await newBlock(['tab', session, '--cwd', cwd]);

/** Opens a session named `name` at `cwd` and returns its block id. */
export const newSession = async (name: string, cwd: string): Promise<number> => await newBlock(['session', name, '--cwd', cwd]);

/** Names the tab that holds `block`. */
export const rename = async (block: number, name: string): Promise<void> => {
  await tern(['rename', String(block), name]);
};

/** Shows `block` in all windows. */
export const focus = async (block: number): Promise<void> => {
  await tern(['focus', String(block)]);
};

/** Closes `block`. */
export const close = async (block: number): Promise<void> => {
  await tern(['close', String(block)]);
};

/** Types `line` and Enter into the shell of `block`. Unlike the other calls, it passes no `--json`, so `tern run` gets only the line to type. */
export const typeInto = async (block: number, line: string): Promise<void> => {
  await must([ternBin(), 'run', String(block), line], 'tern_failed');
};

/** Waits a maximum of `seconds` for the shell of `block` to show its prompt. Gives true at the prompt and false on a timeout (exit 124). Throws `tern_failed` on a different exit status. */
export const waitForPrompt = async (block: number, seconds: number): Promise<boolean> => {
  const bin = ternBin();
  const result = await run([bin, 'wait', String(block), '--until', 'prompt', '--timeout', String(seconds)]);
  if (result.status === 124) {
    return false;
  }
  if (result.status !== 0) {
    throw new CliError('tern_failed', result.stderr.trim() || `${bin} exited ${result.status}`);
  }
  return true;
};

const placedBlocks = (listing: TernListing): PlacedBlock[] => listing.sessions.flatMap(session => session.tabs.flatMap(tab => tab.blocks.map(block => ({ block, session, tab }))));

const cwdOf = (block: TernBlock): string | null => (block.cwd === '' ? null : block.cwd);

const isIn = (dir: string, block: TernBlock): boolean => {
  const cwd = cwdOf(block);
  return cwd !== null && isUnder(cwd, dir);
};

/** All blocks of the tabs of `listing` whose `cwd` is `dir` or a directory in it. */
export const blocksUnder = (listing: TernListing, dir: string): PlacedBlock[] => placedBlocks(listing).filter(({ block }) => isIn(dir, block));

/** All parked panes of `listing` whose `cwd` is `dir` or a directory in it. */
export const parkedUnder = (listing: TernListing, dir: string): TernBlock[] => (listing.detached ?? []).filter(block => isIn(dir, block));

/**
 * The first session of `listing` with a block that has its `cwd` in the repository at `root`, or null. A `cwd` in a checkout of `checkouts` counts for the repository
 * of the folder that ovnfs opened the checkout on. It calls `repoRoot` one time for each different `cwd`, not one time for each block, at most 8 at the same time.
 */
export const sessionForRepo = async (listing: TernListing, root: string, checkouts: readonly OvnfsCheckout[]): Promise<TernSession | null> => {
  const placed = placedBlocks(listing);
  const cwds = [...new Set(placed.map(({ block }) => cwdOf(block)))];
  const roots = new Map(await inspectItems(cwds, async cwd => [cwd, cwd === null ? null : await repoRoot(sourceDirOf(checkouts, cwd))] as const));
  return placed.find(({ block }) => roots.get(cwdOf(block)) === root)?.session ?? null;
};
