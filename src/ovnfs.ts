import path from 'node:path';
import type { Config } from './config.ts';
import { isJsonObject, isString } from './json.ts';
import { findExecutable } from './omp.ts';
import { isUnder, realpathOfExistingPart, slug } from './paths.ts';
import { CliError, must } from './proc.ts';

/** A checkout that `ovnfs ls --json` lists: its name, its path in the ovnfs mount, `source`, the folder that it was opened on, and `git`, true for a git checkout. */
export interface OvnfsCheckout {
  git: boolean;
  name: string;
  path: string;
  source: string;
}

/** One entry of `ovnfs ls --json`, before {@link isCheckout} checks the fields that `tern-wt` reads. */
interface RawCheckout {
  git?: unknown;
  name?: unknown;
  path?: unknown;
  source?: unknown;
}

/** The part of the output of `ovnfs ls --json` that `tern-wt` reads. */
interface RawList {
  checkouts?: unknown;
}

const NO_LIST = 'ovnfs ls --json printed no list of checkouts';

/** The ovnfs binary: `$TERN_WT_OVNFS` when it is set, else `ovnfs` from the absolute directories of `PATH`. Null when that file is not an executable file. */
export const findOvnfs = (): string | null => findExecutable('TERN_WT_OVNFS', 'ovnfs');

/** The ovnfs binary when the options file `config` says `checkout: "auto"` and the binary is found. Else null, and `tern-wt` makes linked worktrees. */
export const checkoutBackend = (config: Config): string | null => (config.checkout === 'auto' ? findOvnfs() : null);

/** The name of the checkout of `branch`: `<repo>-<slug>`, where `<repo>` is the folder name of the main checkout `main` and `<slug>` is the slug of a linked worktree. */
export const checkoutName = (main: string, branch: string): string => `${path.basename(main)}-${slug(branch)}`;

const hasPaths = (entry: RawCheckout): boolean => isString(entry.name) && isString(entry.path) && isString(entry.source);

/** Tells if `entry` has a string `name`, `path` and `source` and a boolean `git`. */
const isCheckout = (entry: RawCheckout): entry is OvnfsCheckout => (entry.git === true || entry.git === false) && hasPaths(entry);

const parseList = (stdout: string): unknown[] => {
  try {
    // SAFETY: `ovnfs ls --json` prints an object. Output that is not JSON, `null`, or no `checkouts` array throws, and the catch gives `ovnfs_failed`.
    const { checkouts } = JSON.parse(stdout) as RawList;
    if (Array.isArray(checkouts)) {
      return checkouts;
    }
    throw new TypeError(NO_LIST);
  } catch {
    throw new CliError('ovnfs_failed', NO_LIST);
  }
};

/**
 * Each entry of `ovnfs ls --json` with a string `name`, `path` and `source` and a boolean `git`, also a checkout that is not a git checkout,
 * so a caller sees each name in use. Throws `ovnfs_failed` when ovnfs fails or prints no list of checkouts.
 */
export const listCheckouts = async (bin: string): Promise<OvnfsCheckout[]> =>
  parseList(await must([bin, 'ls', '--json'], 'ovnfs_failed'))
    .filter(isJsonObject)
    .filter(isCheckout)
    .map(({ git, name, path: dir, source }) => ({ git, name, path: dir, source }));

/** The checkouts of {@link listCheckouts} when {@link checkoutBackend} gives a binary for `config`. Else none, and no ovnfs process starts. */
export const knownCheckouts = async (config: Config): Promise<OvnfsCheckout[]> => {
  const bin = checkoutBackend(config);
  return bin === null ? [] : await listCheckouts(bin);
};

/**
 * The managed checkouts of the main checkout `main`. A managed checkout is a git checkout named `<repo>-…`, where `<repo>` is the folder name of `main`.
 * The real path of its `source` is the real path of `main`. A `source` that is not on disk does not throw.
 */
export const managedCheckouts = (all: readonly OvnfsCheckout[], main: string): OvnfsCheckout[] => {
  const prefix = `${path.basename(main)}-`;
  const realMain = realpathOfExistingPart(main);
  return all.filter(entry => entry.git && entry.name.startsWith(prefix) && realpathOfExistingPart(entry.source) === realMain);
};

/** The checkout that holds `dir`: its path is `dir` or a parent folder of `dir`. Null when no checkout holds `dir`. */
export const checkoutContaining = (all: readonly OvnfsCheckout[], dir: string): OvnfsCheckout | null => all.find(entry => isUnder(dir, entry.path)) ?? null;

/**
 * Runs `ovnfs new <main> --name <name> --rev <commit>` and returns the path that ovnfs prints last.
 * Throws `ovnfs_failed` when ovnfs fails or prints no path.
 */
export const openCheckout = async (bin: string, main: string, name: string, commit: string): Promise<string> => {
  const stdout = await must([bin, 'new', main, '--name', name, '--rev', commit], 'ovnfs_failed');
  const printed = stdout.slice(stdout.trimEnd().lastIndexOf('\n') + 1).trim();
  if (printed === '') {
    throw new CliError('ovnfs_failed', 'ovnfs new printed no path');
  }
  return printed;
};

/** Runs `ovnfs rm --force <name>`. `tern-wt` runs its own guard of work to lose first. Throws `ovnfs_failed` when ovnfs fails. */
export const removeCheckout = async (bin: string, name: string): Promise<void> => {
  await must([bin, 'rm', '--force', name], 'ovnfs_failed');
};
