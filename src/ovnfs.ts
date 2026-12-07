import path from 'node:path';
import type { Config } from './config.ts';
import { currentBranch } from './git.ts';
import { inspectItems } from './inspection-pool.ts';
import { isJsonObject, isString } from './json.ts';
import { findExecutable } from './omp.ts';
import { isUnder, pathConflict, realpathOfExistingPart } from './paths.ts';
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

/** `text` in the form that ovnfs accepts in a checkout name: lowercase, with each character that is not in `[a-z0-9._-]` made `-`. */
const checkoutPart = (text: string): string => text.toLowerCase().replaceAll(/[^a-z0-9._-]/gu, '-');

/**
 * The name of the checkout of `branch`: `<repo>-<slug>`, where `<repo>` is the folder name of the main checkout `main` and `<slug>` is the branch.
 * The name is lowercase, and each character that ovnfs refuses, not in `[a-z0-9._-]`, becomes `-`, so each `/` of the branch becomes `-` as in a linked worktree.
 */
export const checkoutName = (main: string, branch: string): string => checkoutPart(`${path.basename(main)}-${branch}`);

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
 * The managed checkouts of the main checkout `main`. A managed checkout is a git checkout named `<repo>-…`, where `<repo>` is the folder name of `main`
 * as {@link checkoutName} writes it. The real path of its `source` is the real path of `main`. A `source` that is not on disk does not throw.
 */
export const managedCheckouts = (all: readonly OvnfsCheckout[], main: string): OvnfsCheckout[] => {
  const prefix = checkoutPart(`${path.basename(main)}-`);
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

/**
 * The checkout of `branch` that `create` reuses: a managed checkout of `main` with its HEAD on `branch`, with the name it has. Null when there is none
 * and no checkout has the name `name`. Throws `path_conflict` when a checkout that is not on `branch`, or that `tern-wt` does not manage for `main`, has that name.
 */
export const reusableCheckout = async (all: readonly OvnfsCheckout[], main: string, name: string, branch: string): Promise<OvnfsCheckout | null> => {
  const managed = managedCheckouts(all, main);
  const heads = await inspectItems(managed, async checkout => await currentBranch(checkout.path));
  const onBranch = managed.find((_checkout, index) => heads[index] === branch);
  if (onBranch) {
    return onBranch;
  }
  const taken = all.find(checkout => checkout.name === name);
  if (taken) {
    throw pathConflict(taken.path, branch);
  }
  return null;
};

/**
 * Opens the checkout `name` of `main` at `commit` with {@link openCheckout}, then runs `step` in it. When `step` throws, it removes the checkout
 * with {@link removeCheckout} and throws the error of `step`. When the removal fails too, the error of `step` keeps its code, and its message
 * gets `; checkout <name> not removed: <ovnfs message>`. Gives the path of the checkout.
 */
export const openCheckoutThen = async (bin: string, main: string, name: string, commit: string, step: (dir: string) => Promise<void>): Promise<string> => {
  const dir = await openCheckout(bin, main, name, commit);
  try {
    await step(dir);
  } catch (error) {
    // SAFETY: the steps of `create` run git or gh through `must`, which throws a CliError only.
    const failed = error as CliError;
    try {
      await removeCheckout(bin, name);
    } catch (removalError) {
      // SAFETY: `removeCheckout` throws a CliError only.
      throw new CliError(failed.code, `${failed.message}; checkout ${name} not removed: ${(removalError as CliError).message}`, failed.extra);
    }
    throw failed;
  }
  return dir;
};
