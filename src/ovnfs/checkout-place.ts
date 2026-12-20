import { randomUUID } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";

import { ternWtHome } from "@/config/paths/paths.ts";
import { CliError, run } from "@/core/proc/proc.ts";
import { heldCommits } from "@/git/commits/history.ts";
import {
  commitOf,
  gitMust,
  gitRun,
  hasRef,
  isAncestor,
  originFetches,
} from "@/git/git.ts";
import { openCheckout, removeCheckout } from "@/ovnfs/ovnfs.ts";
import { guardCheckoutToFinish } from "@/worktree/work-to-lose.ts";

/** The file system calls and the user id that the lock of a checkout uses. A test passes a host that runs a second `create` before a call. */
export interface LockHost {
  /** Makes the hard link `target` to the file `existing`. */
  link: (existing: string, target: string) => void;
  /** Reads the file `file` as UTF-8 text. */
  read: (file: string) => string;
  /** Moves the file `from` to `to`. */
  rename: (from: string, to: string) => void;
  /** Removes the file `file`. With `force`, a missing file is no error. */
  remove: (file: string, options?: { force: boolean }) => void;
  /** The user id of this process. */
  uid: () => number;
}

/** The real file system and the real user id of this process. */
export const lockHost: LockHost = {
  link: linkSync,
  read: (file) => readFileSync(file, "utf-8"),
  rename: renameSync,
  remove: rmSync,
  // SAFETY: tern-wt runs on macOS and Linux, where Node.js and Bun have `process.getuid`.
  uid: () => (process as NodeJS.Process & { getuid: () => number }).getuid(),
};

const startOf = async (pid: string) => {
  const result = await run(["ps", "-o", "lstart=", "-p", pid]);

  return result.status === 0 ? result.stdout.trim() : null;
};

const liveHolder = async (text: string) => {
  const [pid, start] = text.split("\n");

  return (await startOf(pid)) === start ? pid : null;
};

const heldByOther = (file: string, name: string) =>
  new CliError(
    "path_conflict",
    `${file} holds the checkout ${name} for a different tern-wt process`,
    { path: file }
  );

const linkOrRead: (
  file: string,
  draft: string,
  host: LockHost
) => string | null = (file, draft, host) => {
  try {
    host.link(draft, file);

    return null;
  } catch (error) {
    // SAFETY: `linkSync` throws a Node.js system error, which has a `code`.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    try {
      return host.read(file);
    } catch (readError) {
      // SAFETY: `readFileSync` throws a Node.js system error, which has a `code`.
      if ((readError as NodeJS.ErrnoException).code !== "ENOENT") {
        throw readError;
      }

      return linkOrRead(file, draft, host);
    }
  }
};

const removeStale = (
  file: string,
  aside: string,
  seen: string,
  name: string,
  host: LockHost
) => {
  host.rename(file, aside);

  try {
    if (host.read(aside) !== seen) {
      host.link(aside, file);
    }
  } catch (error) {
    // SAFETY: `readFileSync` and `linkSync` throw a Node.js system error, which has a `code`.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    throw heldByOther(file, name);
  } finally {
    host.remove(aside);
  }
};

const takeLock = async (
  file: string,
  draft: string,
  name: string,
  host: LockHost,
  removed?: string
) => {
  const seen = linkOrRead(file, draft, host);

  if (seen === null) {
    return;
  }

  if (seen === removed) {
    throw heldByOther(file, name);
  }

  const holder = await liveHolder(seen);

  if (holder !== null) {
    throw new CliError(
      "path_conflict",
      `${file} holds the checkout ${name} for the tern-wt process ${holder}`,
      { path: file }
    );
  }

  try {
    removeStale(file, `${draft}.stale`, seen, name, host);
  } catch (error) {
    // SAFETY: the file system calls throw a Node.js system error, which has a `code`, and `CliError` has a `code` too.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  await takeLock(file, draft, name, host, seen);
};

const releaseLock = (file: string, own: string, host: LockHost) => {
  let text: string;

  try {
    text = host.read(file);
  } catch (error) {
    // SAFETY: `readFileSync` throws a Node.js system error, which has a `code`.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }

    return;
  }

  if (text === own) {
    host.remove(file, { force: true });
  }
};

const NO_FOLDER: ReadonlySet<string | undefined> = new Set([
  "ENOTDIR",
  "EACCES",
  "ENOENT",
  "ELOOP",
]);

interface FolderEntry {
  path: string;
  stat: Stats;
}

const folderEntry = (folder: string, resolve: (folder: string) => string) => {
  try {
    if (lstatSync(folder, { throwIfNoEntry: false }) === undefined) {
      mkdirSync(folder, { mode: 0o700, recursive: true });
    }

    const resolved = resolve(folder);

    return { path: resolved, stat: lstatSync(resolved) } satisfies FolderEntry;
  } catch (error) {
    // SAFETY: `lstatSync`, `mkdirSync` and `realpathSync` throw a Node.js system error, which has a `code`.
    if (NO_FOLDER.has((error as NodeJS.ErrnoException).code)) {
      return null;
    }

    throw error;
  }
};

const requireOwnFolder = (
  folder: string,
  resolve: (folder: string) => string,
  uid: () => number
) => {
  const entry = folderEntry(folder, resolve);

  if (
    entry === null ||
    !entry.stat.isDirectory() ||
    entry.stat.uid !== uid() ||
    /[2367]/u.test(entry.stat.mode.toString(8).slice(-2))
  ) {
    throw new CliError(
      "path_conflict",
      `${folder} is not a folder that only this user can write, so it cannot hold the checkout locks`,
      { path: folder }
    );
  }

  return entry.path;
};

const lockFolder = (uid: () => number) => {
  const home = requireOwnFolder(ternWtHome(), realpathSync, uid);

  return requireOwnFolder(path.join(home, "locks"), (folder) => folder, uid);
};

/**
 * Runs `work` while this process holds the lock of the checkout `name`: the file `<name>.lock` of the lock folder, which holds
 * the process id of the `create` and the start time of that process. Throws `path_conflict` with the lock file as `path` when a running process
 * holds the lock. A lock of a process that stopped is stale, and this process gets it. When `work` stops, it removes the lock if the lock still
 * holds its text. `create` holds it from the lookup of the checkout to the end of its branch step, so a second `create` does not finish a
 * checkout that this one opens.
 *
 * The lock folder is `locks` in the tern-wt folder ({@link ternWtHome}). It makes the two folders with mode 700 when they are not there. It throws
 * `path_conflict` with the folder as `path` when the tern-wt folder or the lock folder is not a folder that this user owns, or when the group or
 * other users can write to it: a different user could then make, move or remove a lock, or replace the lock folder with a different one. A file
 * system error for a path that cannot be a folder of this user gives the same error: a parent of the path is a file, a parent folder denies access
 * to this user, a symbolic link goes to nothing, or symbolic links make a loop. The tern-wt folder can be a symbolic link to such a folder. The
 * check reads each link of that path one time and uses the lock folder with no link in its path, so a link that changes after the check does not
 * move the locks. The lock folder cannot be a link. The folders above the tern-wt folder are not examined.
 *
 * A running process holds a lock when the process with the id of the lock runs with the start time that the lock records, as `ps -o lstart=`
 * gives it. A process of a different user counts too. A different start time, or none, is a process that got the id of a holder that stopped.
 * This process writes its lock text to a draft file and links the lock file to the draft, so no reader sees a lock without its text. It removes a
 * stale lock one time: it moves the lock aside and removes it there when it still holds the text it read. A different text is the lock of a
 * second `create` that got the stale lock first, so it puts that lock back, and throws `path_conflict` when a third `create` got the lock before
 * the put-back. When the lock that it tried to remove is there again with the same text, it throws `path_conflict` and does not remove it again. A lock that
 * goes away while this process reads or moves it lets it try again. It removes the lock at the end only when the lock holds the text of this
 * process, and does nothing when the lock file is gone.
 *
 * @param name - The name of the checkout to lock.
 * @param work - The work that runs while this process holds the lock.
 * @param host - The file system calls and the user id of the lock, by default the real ones ({@link lockHost}).
 * @returns The value that `work` gives.
 */
export const holdCheckout = async <T>(
  name: string,
  work: (name: string) => Promise<T>,
  host: LockHost = lockHost
) => {
  const file = path.join(lockFolder(host.uid), `${name}.lock`);
  const own = `${process.pid}\n${await startOf(String(process.pid))}`;
  const draft = `${file}.${randomUUID()}`;
  writeFileSync(draft, own);

  try {
    await takeLock(file, draft, name, host);
  } finally {
    rmSync(draft);
  }

  try {
    return await work(name);
  } finally {
    releaseLock(file, own, host);
  }
};

const withRecovery = (failed: CliError, detail: string) =>
  new CliError(failed.code, `${failed.message}; ${detail}`, failed.extra);

/**
 * Opens the checkout `name` of `main` at the commit of the ref `start` of `main` with {@link openCheckout}, then runs `step` in it, and gives
 * the path of the checkout. When `step` throws, it removes the checkout with {@link removeCheckout} and throws the error of `step`. When the
 * removal fails too, a {@link CliError} of `step` keeps its code and its fields, and its message gets
 * `; checkout <name> not removed: <ovnfs message>; run create again to finish it, or remove <path>`. A different error stays as it is.
 *
 * @param bin - The path of the ovnfs program.
 * @param main - The directory of the main checkout.
 * @param name - The name of the new checkout.
 * @param start - The ref of the main checkout that the checkout opens at.
 * @param step - The work that runs in the new checkout.
 * @returns The path of the new checkout.
 */
export const openCheckoutThen = async (
  bin: string,
  main: string,
  name: string,
  start: string,
  step: (dir: string) => Promise<void>
) => {
  const dir = await openCheckout(bin, main, name, await commitOf(main, start));

  try {
    await step(dir);
  } catch (error) {
    try {
      await removeCheckout(bin, name);
    } catch (removalError) {
      if (!(error instanceof CliError)) {
        throw error;
      }

      // SAFETY: `removeCheckout` throws a CliError only.
      throw withRecovery(
        error,
        `checkout ${name} not removed: ${(removalError as CliError).message}; run create again to finish it, or remove ${dir}`
      );
    }

    throw error;
  }

  return dir;
};

/** The branch that `create` puts a checkout that an earlier `create` left on. */
export interface LeftPlace {
  /** The branch of the checkout. */
  branch: string;
  /** True for `--new`: the branch is a new name. */
  isNew: boolean;
  /** True when the branch step gets its own commits, as `gh pr checkout` does. */
  ownFetch: boolean;
  /** The ref of the main checkout that the branch starts at. */
  start: string;
}

const commitOnlyInCheckout = async (dir: string, main: string, ref: string) => {
  const own = await gitRun(
    dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`
  );

  if (own.status !== 0) {
    return null;
  }

  const commit = own.stdout.trim();
  const held = await heldCommits(main, [commit]);

  return held.has(commit) ? null : commit;
};

const copyStartRef = async (
  dir: string,
  main: string,
  start: string,
  fetched: boolean
) => {
  const printed = await gitMust(
    main,
    "rev-parse",
    "--symbolic-full-name",
    start
  );

  const ref = printed.trim();

  const copied =
    ref.startsWith("refs/heads/") ||
    (fetched && (await originFetches(dir, ref)));

  const only = copied ? null : await commitOnlyInCheckout(dir, main, ref);
  const force = only === null ? "+" : "";

  try {
    await gitMust(dir, "fetch", "--no-tags", main, `${force}${ref}:${ref}`);
  } catch (error) {
    if (only === null) {
      throw error;
    }

    // SAFETY: `gitMust` throws a CliError only.
    throw withRecovery(
      error as CliError,
      `${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${dir}`
    );
  }
};

/**
 * Puts the checkout at `dir`, that an earlier `create` left, on `place.branch`, and gives the warnings of that step. The caller holds the lock of
 * the checkout ({@link holdCheckout}). It first throws `dirty_worktree` when the checkout has work to lose. It keeps the checkout when a step
 * throws, because the checkout was on disk before. Then:
 * - When `place.ownFetch` is true, it runs `step` and stops.
 * - Else it copies the start ref of the main checkout `main` into the checkout, which has the refs of the time when ovnfs opened it. Then:
 *   - With `place.isNew`, it deletes a local branch of the name that the checkout has, then runs `step`.
 *   - With no local branch of the name, it runs `step`.
 *   - With a local branch of the name, it switches to that branch and does not run `step`. It fast-forwards the branch to the start commit when
 *     the branch is behind. Else it keeps the branch as it is and gives the warning
 *     `branch <branch> not moved to <start>: its tip <commit> has commits that <start> does not hold`.
 *
 * The copy keeps the full ref name. A local branch of the checkout is set to the commit of `main`, also when that is not a fast-forward. A
 * remote-tracking ref of the checkout gets the same copy when `main` holds its commit, for example after a force push of the branch. The guard of
 * work to lose ({@link guardCheckoutToFinish}) fetches `origin` in the checkout first. When that fetch did not fail, each ref that it writes
 * ({@link originFetches}) holds what `origin` holds, so its commit is not work to lose, and it gets the copy too. Else a remote-tracking ref that
 * holds a commit that `main` does not hold moves only by a fast-forward, so the copy keeps that commit and git refuses it. That occurs when the
 * fetch failed, or when the fetch refspecs of `origin` in the checkout do not write that ref, for example in a clone of one branch. The error is
 * then `git_failed` with the git message, the ref and the commit. It tells the user to push that commit, then to remove the checkout, because a
 * second `create` gets the same refusal. Each other failure of the copy keeps its git error as it is.
 *
 * @param main - The directory of the main checkout.
 * @param dir - The directory of the checkout that an earlier `create` left.
 * @param place - The branch, the start ref and the flags for the checkout.
 * @param step - The branch step that runs in the checkout.
 * @returns The warnings of the step, which is empty when there is no warning.
 */
export const finishLeft = async (
  main: string,
  dir: string,
  place: LeftPlace,
  step: (dir: string) => Promise<void>
) => {
  const fetched = await guardCheckoutToFinish(dir, main);

  if (place.ownFetch) {
    await step(dir);

    return [];
  }

  const commit = await commitOf(main, place.start);
  await copyStartRef(dir, main, place.start, fetched);
  const hasOwn = await hasRef(dir, `refs/heads/${place.branch}`);

  if (hasOwn && place.isNew) {
    await gitMust(dir, "branch", "-D", "--", place.branch);
  }

  if (!hasOwn || place.isNew) {
    await step(dir);

    return [];
  }

  await gitMust(dir, "switch", "--quiet", place.branch);

  if (await isAncestor(dir, "HEAD", commit)) {
    await gitMust(dir, "merge", "--ff-only", "--quiet", commit);

    return [];
  }

  const tip = await commitOf(dir, "HEAD");

  return [
    `branch ${place.branch} not moved to ${place.start}: its tip ${tip} has commits that ${place.start} does not hold`,
  ];
};
