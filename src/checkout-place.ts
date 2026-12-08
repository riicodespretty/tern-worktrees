import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { commitOf, gitMust, gitRun, hasRef, heldCommits, isAncestor } from './git.ts';
import { openCheckout, removeCheckout } from './ovnfs.ts';
import type { OvnfsCheckout } from './ovnfs.ts';
import { CliError } from './proc.ts';
import { guardCheckoutToFinish } from './work-to-lose.ts';

/** The process id that the lock file `file` names when that process runs, else null: a file that names no process id above 0, or a process that stopped. */
const liveHolder = (file: string): number | null => {
  let pid = 0;
  try {
    pid = Number(String(readFileSync(file)));
    if (pid <= 0) {
      return null;
    }
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    // SAFETY: `readFileSync` and `process.kill` throw a Node.js system error, which has a `code`.
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? pid : null;
  }
};

/**
 * Makes the lock file `file` with the process id of this process. When `file` is on disk, it throws `path_conflict` with `file` as `path` while
 * the process that the file names runs. Else that lock is stale: it removes the file and tries again.
 */
const takeLock = (file: string, name: string): void => {
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' });
  } catch (error) {
    // SAFETY: `writeFileSync` throws a Node.js system error, which has a `code`.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
    const holder = liveHolder(file);
    if (holder !== null) {
      throw new CliError('path_conflict', `${file} holds the checkout ${name} for the tern-wt process ${holder}`, { path: file });
    }
    rmSync(file, { force: true });
    takeLock(file, name);
  }
};

/**
 * Runs `work` while this process holds the lock of the checkout `name`: the file `<system temp folder>/tern-wt-locks/<name>.lock`, which holds
 * the process id of the `create`. Throws `path_conflict` with the lock file as `path` when a running process holds the lock. A lock of a process
 * that stopped is stale, and this process gets it. Removes the lock when `work` stops. `create` holds it from the lookup of the checkout to the
 * end of its branch step, so a second `create` does not finish a checkout that this one opens.
 */
export const holdCheckout = async <T>(name: string, work: (name: string) => Promise<T>): Promise<T> => {
  const file = path.join(tmpdir(), 'tern-wt-locks', `${name}.lock`);
  mkdirSync(path.dirname(file), { recursive: true });
  takeLock(file, name);
  try {
    return await work(name);
  } finally {
    rmSync(file, { force: true });
  }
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
  /** The detached checkout with the name `name` that an earlier `create` left, from `reusableCheckout`, or null. */
  left: OvnfsCheckout | null;
  /** The name of the checkout. */
  name: string;
  /** True when the branch step gets its own commits, as `gh pr checkout` does. */
  ownFetch: boolean;
  /** The ref of the main checkout that the branch starts at. */
  start: string;
}

/** The commit of the ref `ref` of the checkout at `dir` when the main checkout `main` does not hold it ({@link heldCommits}). Null when it holds it, or when the checkout has no such ref. */
const commitOnlyInCheckout = async (dir: string, main: string, ref: string): Promise<string | null> => {
  const own = await gitRun(dir, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (own.status !== 0) {
    return null;
  }
  const commit = own.stdout.trim();
  const held = await heldCommits(main, [commit]);
  return held.has(commit) ? null : commit;
};

/**
 * Copies the ref `start` of `main` into the checkout at `dir`, with its full ref name. A local branch of that name that the checkout has is set
 * to the commit of `main`, also when that is not a fast-forward. A remote-tracking ref of the checkout gets the same copy when the main checkout
 * holds its commit, for example after a force push of the branch. A remote-tracking ref of the checkout that holds a commit that the main
 * checkout does not hold moves only by a fast-forward, so the copy keeps that commit, which the guard of work to lose does not count. Git then
 * refuses the copy.
 *
 * The error is then `git_failed` with the git message, the ref and the commit. It tells the user to push that commit, then to remove the
 * checkout, because a second `create` gets the same refusal. Each other failure of the copy keeps its git error as it is.
 */
const copyStartRef = async (dir: string, main: string, start: string): Promise<void> => {
  const printed = await gitMust(main, 'rev-parse', '--symbolic-full-name', start);
  const ref = printed.trim();
  const only = ref.startsWith('refs/heads/') ? null : await commitOnlyInCheckout(dir, main, ref);
  const force = only === null ? '+' : '';
  try {
    await gitMust(dir, 'fetch', '--no-tags', main, `${force}${ref}:${ref}`);
  } catch (error) {
    if (only === null) {
      throw error;
    }
    // SAFETY: `gitMust` throws a CliError only.
    const failed = error as CliError;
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
 * Keeps `place.left` when the branch step throws, because it was on disk before this call. The caller holds the lock of the checkout
 * ({@link holdCheckout}).
 */
export const checkoutThen = async (bin: string, site: CheckoutSite, place: CheckoutPlace, step: (dir: string) => Promise<void>): Promise<string> => {
  const commit = await commitOf(site.root, place.start);
  if (place.left === null) {
    return await openCheckoutThen(bin, site.root, place.name, commit, step);
  }
  await finishLeft(site, place, place.left.path, commit, step);
  return place.left.path;
};
