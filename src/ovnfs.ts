import path from 'node:path';
import type { Config } from './config.ts';
import { commitOf, currentBranch, gitMust, gitRun, hasRef, isAncestor } from './git.ts';
import { inspectItems } from './inspection-pool.ts';
import { isJsonObject, isString } from './json.ts';
import { findExecutable } from './omp.ts';
import { isUnder, pathConflict, realpathOfExistingPart } from './paths.ts';
import { CliError, must } from './proc.ts';
import { guardCheckoutToFinish } from './work-to-lose.ts';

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

/** The part of the output of `ovnfs status --json` that `tern-wt` reads. */
interface RawStatus {
  mount?: unknown;
}

const NO_LIST = 'ovnfs ls --json printed no list of checkouts';

const NO_MOUNT = 'ovnfs status --json printed no mount';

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

/** The start of the name of each managed checkout of the main checkout `main`: its folder name and `-`, as {@link checkoutName} writes it. */
export const managedPrefix = (main: string): string => checkoutPart(`${path.basename(main)}-`);

/**
 * The managed checkouts of the main checkout `main`: each git checkout with a name that starts with {@link managedPrefix} of `main` and a
 * `source` with the real path of `main`. A `source` that is not on disk does not make it throw.
 */
export const managedCheckouts = (all: readonly OvnfsCheckout[], main: string): OvnfsCheckout[] => {
  const prefix = managedPrefix(main);
  const realMain = realpathOfExistingPart(main);
  return all.filter(entry => entry.git && entry.name.startsWith(prefix) && realpathOfExistingPart(entry.source) === realMain);
};

/** The checkout that holds `dir`: its path is `dir` or a parent folder of `dir`. Null when no checkout holds `dir`. */
export const checkoutContaining = (all: readonly OvnfsCheckout[], dir: string): OvnfsCheckout | null => all.find(entry => isUnder(dir, entry.path)) ?? null;

const sourceDirFrom = (all: readonly OvnfsCheckout[], dir: string, seen: ReadonlySet<string>): string => {
  const checkout = checkoutContaining(all, dir);
  return checkout === null || seen.has(checkout.path) ? dir : sourceDirFrom(all, checkout.source, new Set([...seen, checkout.path]));
};

/**
 * The folder that gives the repository of `dir`. When a checkout of `all` holds `dir`, it is the folder that ovnfs opened that checkout on,
 * and when that folder is in a checkout too, it follows that checkout the same way. Else it is `dir`.
 * When the walk comes back to a checkout that it saw before, for example when two records name each other as source, it stops at the folder
 * that it has, and git resolves that folder.
 */
export const sourceDirOf = (all: readonly OvnfsCheckout[], dir: string): string => sourceDirFrom(all, dir, new Set());

/** The HEAD of a checkout at `path`: its branch, null when HEAD is detached, and `date`, the commit time of HEAD in seconds, 0 when git cannot read it. */
export interface CheckoutHead {
  branch: string | null;
  date: number;
  path: string;
}

const readHead = async (checkout: OvnfsCheckout): Promise<CheckoutHead> => {
  const branch = await currentBranch(checkout.path);
  const log = await gitRun(checkout.path, 'log', '-1', '--format=%ct', 'HEAD');
  return { branch, date: Number(log.stdout), path: checkout.path };
};

/** The HEAD of each checkout of `checkouts`, in that order, at most 8 read at the same time. */
export const checkoutHeads = async (checkouts: readonly OvnfsCheckout[]): Promise<CheckoutHead[]> => await inspectItems(checkouts, readHead);

const parseMount = (stdout: string): string => {
  try {
    // SAFETY: `ovnfs status --json` prints an object. Output that is not JSON, `null`, or no string `mount` throws, and the catch gives `ovnfs_failed`.
    const { mount } = JSON.parse(stdout) as RawStatus;
    if (isString(mount)) {
      return mount;
    }
    throw new TypeError(NO_MOUNT);
  } catch {
    throw new CliError('ovnfs_failed', NO_MOUNT);
  }
};

/** The folder that holds the checkouts: the `mount` that `ovnfs status --json` prints, also before the first checkout. Throws `ovnfs_failed` when ovnfs fails or prints no mount. */
export const checkoutMount = async (bin: string): Promise<string> => parseMount(await must([bin, 'status', '--json'], 'ovnfs_failed'));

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

/** Runs `ovnfs rm --force <name>`. `--force` skips the check of ovnfs, so the caller checks for work to lose first. Throws `ovnfs_failed` when ovnfs fails. */
export const removeCheckout = async (bin: string, name: string): Promise<void> => {
  await must([bin, 'rm', '--force', name], 'ovnfs_failed');
};

/** A checkout that `create` uses for a branch: `finish` is false for a checkout on the branch, and true for a detached checkout that an earlier `create` left. */
export interface BranchCheckout {
  checkout: OvnfsCheckout;
  finish: boolean;
}

/**
 * Gives the checkout that `create` uses for `branch`. That is a managed checkout of `main` that has its HEAD on `branch` (`finish` is false).
 * Else it is the managed checkout of `main` with the name `name` and a detached HEAD (`finish` is true). The checkout on `branch` can have a
 * different name. Gives null when there is no such checkout. Throws `path_conflict` when a different checkout has the name `name`: one on a
 * different branch, or one that `tern-wt` does not manage for `main`.
 */
export const reusableCheckout = async (all: readonly OvnfsCheckout[], main: string, name: string, branch: string): Promise<BranchCheckout | null> => {
  const managed = managedCheckouts(all, main);
  const heads = await inspectItems(managed, async checkout => await currentBranch(checkout.path));
  const onBranch = managed.find((_checkout, index) => heads[index] === branch);
  if (onBranch) {
    return { checkout: onBranch, finish: false };
  }
  const taken = all.find(checkout => checkout.name === name);
  if (!taken) {
    return null;
  }
  if (heads[managed.indexOf(taken)] === null) {
    return { checkout: taken, finish: true };
  }
  throw pathConflict(taken.path, branch);
};

/**
 * Opens the checkout `name` of `main` at `commit` with {@link openCheckout}, then runs `step` in it. When `step` throws, it removes the checkout
 * with {@link removeCheckout} and throws the error of `step`. When the removal fails too, the error of `step` keeps its code and its fields, and
 * its message gets `; checkout <name> not removed: <ovnfs message>; run create again to finish it, or remove <path>`. Gives the path of the checkout.
 */
const openCheckoutThen = async (bin: string, main: string, name: string, commit: string, step: (dir: string) => Promise<void>): Promise<string> => {
  const dir = await openCheckout(bin, main, name, commit);
  try {
    await step(dir);
  } catch (error) {
    // SAFETY: the steps of `create` run git or gh through `must`, which throws a CliError only.
    const failed = error as CliError;
    try {
      await removeCheckout(bin, name);
    } catch (removalError) {
      const recovery = `run create again to finish it, or remove ${dir}`;
      // SAFETY: `removeCheckout` throws a CliError only.
      throw new CliError(failed.code, `${failed.message}; checkout ${name} not removed: ${(removalError as CliError).message}; ${recovery}`, failed.extra);
    }
    throw failed;
  }
  return dir;
};

/** Where `create` puts a checkout of the main checkout. */
export interface CheckoutPlace {
  /** The branch of the checkout. */
  branch: string;
  /** True for `--new`: the branch is a new name. */
  isNew: boolean;
  /** The detached checkout with the name `name` that an earlier `create` left, from {@link reusableCheckout}, or null. */
  left: OvnfsCheckout | null;
  /** The name of the checkout. */
  name: string;
  /** True when the branch step gets its own commits, as `gh pr checkout` does. */
  ownFetch: boolean;
  /** The ref of the main checkout that the branch starts at. */
  start: string;
}

/** The commit of the ref `ref` of the checkout at `dir` when the ref `ref` of the main checkout `main` does not hold it. Null when it holds it, or when the checkout has no such ref. */
const commitOnlyInCheckout = async (dir: string, main: string, ref: string): Promise<string | null> => {
  const own = await gitRun(dir, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (own.status !== 0) {
    return null;
  }
  const commit = own.stdout.trim();
  return (await isAncestor(main, commit, ref)) ? null : commit;
};

/**
 * Copies the ref `start` of `main` into the checkout at `dir`, with its full ref name. A local branch of that name that the checkout has is set
 * to the commit of `main`, also when that is not a fast-forward. A remote-tracking ref moves only by a fast-forward. Thus the copy keeps each
 * commit that only that ref of the checkout holds, which the guard of work to lose does not count. When that ref of the checkout holds a commit
 * that the ref of `main` does not hold, git refuses the copy.
 *
 * The error is then `git_failed` with the git message, the ref and the commit. It tells the user to push that commit, then to remove the
 * checkout, because a second `create` gets the same refusal. Each other failure of the copy keeps its git error as it is.
 */
const copyStartRef = async (dir: string, main: string, start: string): Promise<void> => {
  const printed = await gitMust(main, 'rev-parse', '--symbolic-full-name', start);
  const ref = printed.trim();
  const force = ref.startsWith('refs/heads/') ? '+' : '';
  try {
    await gitMust(dir, 'fetch', '--no-tags', main, `${force}${ref}:${ref}`);
  } catch (error) {
    // SAFETY: `gitMust` throws a CliError only.
    const failed = error as CliError;
    const only = await commitOnlyInCheckout(dir, main, ref);
    if (only === null) {
      throw failed;
    }
    const hint = `${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${dir}`;
    throw new CliError('git_failed', `${failed.message}; ${hint}`);
  }
};

/** The main checkout `root` that `create` works on, and `warnings`, the list of warnings of `create`. A finish adds its warnings to that list. */
export interface CheckoutSite {
  root: string;
  warnings: string[];
}

/**
 * Puts the checkout at `dir`, that an earlier `create` left, on `place.branch`. It first throws `dirty_worktree` when the checkout has work to
 * lose. Then:
 * - When `place.ownFetch` is true, it runs `step` and stops.
 * - Else it copies the start ref of the main checkout into the checkout, which has the refs of the time when ovnfs opened it. Then:
 *   - With `place.isNew`, it deletes a local branch of the name that the checkout has, then runs `step`.
 *   - With no local branch of the name, it runs `step`.
 *   - With a local branch of the name, it switches to that branch and does not run `step`. It fast-forwards the branch to `commit` when the
 *     branch is behind. Else it keeps the branch as it is and adds the warning
 *     `branch <branch> not moved to <start>: its tip <commit> has commits that <start> does not hold`.
 */
const finishLeft = async (site: CheckoutSite, place: CheckoutPlace, dir: string, commit: string, step: (dir: string) => Promise<void>): Promise<void> => {
  await guardCheckoutToFinish(dir, site.root);
  if (place.ownFetch) {
    await step(dir);
    return;
  }
  await copyStartRef(dir, site.root, place.start);
  const hasOwn = await hasRef(dir, `refs/heads/${place.branch}`);
  if (hasOwn && place.isNew) {
    await gitMust(dir, 'branch', '-D', '--', place.branch);
  }
  if (!hasOwn || place.isNew) {
    await step(dir);
    return;
  }
  await gitMust(dir, 'switch', '--quiet', place.branch);
  if (await isAncestor(dir, 'HEAD', commit)) {
    await gitMust(dir, 'merge', '--ff-only', '--quiet', commit);
    return;
  }
  const tip = await commitOf(dir, 'HEAD');
  site.warnings.push(`branch ${place.branch} not moved to ${place.start}: its tip ${tip} has commits that ${place.start} does not hold`);
};

/**
 * Puts a checkout of the main checkout `site.root` on its branch, and gives its path. When `place.left` is null, opens the checkout `place.name` at
 * the commit of `place.start` with {@link openCheckoutThen}, then runs `step` in that checkout. Else finishes `place.left` and opens no checkout.
 * Keeps `place.left` when the branch step throws, because it was on disk before this call.
 */
export const checkoutThen = async (bin: string, site: CheckoutSite, place: CheckoutPlace, step: (dir: string) => Promise<void>): Promise<string> => {
  const commit = await commitOf(site.root, place.start);
  if (place.left === null) {
    return await openCheckoutThen(bin, site.root, place.name, commit, step);
  }
  await finishLeft(site, place, place.left.path, commit, step);
  return place.left.path;
};
