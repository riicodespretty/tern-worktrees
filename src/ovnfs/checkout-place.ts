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

import { ternWtHome } from "@/config/paths.ts";
import { CliError, run } from "@/core/proc.ts";
import {
  commitOf,
  gitMust,
  gitRun,
  hasRef,
  isAncestor,
  originFetches,
} from "@/git/git.ts";
import { heldCommits } from "@/git/history.ts";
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

/**
 * The start time of the process `pid`, as `ps -o lstart=` gives it, or null when no process runs with that id.
 *
 * @param pid - The id of the process to look up.
 * @returns The start time of the process as `ps -o lstart=` gives it, or null when no process runs with that id.
 */
const startOf = async (pid: string): Promise<string | null> => {
  const result = await run(["ps", "-o", "lstart=", "-p", pid]);

  return result.status === 0 ? result.stdout.trim() : null;
};

/**
 * The process id that the lock text `text` names when that process runs with the start time that the text records, else null. A process of
 * a different user counts too. A different start time, or none, is a process that got the id of a holder that stopped.
 *
 * @param text - The text of a lock file: the process id on one line and the start time on the next line.
 * @returns The process id of the lock when that process runs with the recorded start time, else null.
 */
const liveHolder = async (text: string): Promise<string | null> => {
  const [pid, start] = text.split("\n");

  return (await startOf(pid)) === start ? pid : null;
};

/**
 * Takes away the lock file `file` when it is stale, one time. It reads the lock, moves it to `aside`, and removes it there when it still holds
 * the text it read. A different text is the lock of a second `create` that got the stale lock first, so it puts that lock back. Throws
 * `path_conflict` with `file` as `path` when the process that the lock names runs, and when a third `create` got the lock before the put-back.
 * It removes `aside` in each case.
 *
 * @param file - The path of the lock file that is stale.
 * @param aside - The path that the lock file moves to before its removal.
 * @param name - The name of the checkout that the lock is for.
 * @param host - The file system calls of the lock.
 */
const takeOver = async (
  file: string,
  aside: string,
  name: string,
  host: LockHost
): Promise<void> => {
  const seen = host.read(file);
  const holder = await liveHolder(seen);

  if (holder !== null) {
    throw new CliError(
      "path_conflict",
      `${file} holds the checkout ${name} for the tern-wt process ${holder}`,
      { path: file }
    );
  }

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

    throw new CliError(
      "path_conflict",
      `${file} holds the checkout ${name} for a different tern-wt process`,
      { path: file }
    );
  } finally {
    host.remove(aside);
  }
};

/**
 * Links the lock file `file` to `draft`, which holds the text of the lock of this process, so no reader sees the lock without its text. A
 * lock on disk that is stale goes first ({@link takeOver}). A lock that goes away while this process reads or moves it lets it try again.
 *
 * @param file - The path of the lock file.
 * @param draft - The path of the file that holds the lock text of this process.
 * @param name - The name of the checkout that the lock is for.
 * @param host - The file system calls of the lock.
 */
const takeLock = async (
  file: string,
  draft: string,
  name: string,
  host: LockHost
): Promise<void> => {
  try {
    host.link(draft, file);

    return;
  } catch (error) {
    // SAFETY: `linkSync` throws a Node.js system error, which has a `code`.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }

  try {
    await takeOver(file, `${draft}.stale`, name, host);
  } catch (error) {
    // SAFETY: the file system calls throw a Node.js system error, which has a `code`, and `CliError` has a `code` too.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  await takeLock(file, draft, name, host);
};

/**
 * Removes the lock file `file` when it holds `own`, the text of the lock of this process. It does nothing when the lock file is gone.
 *
 * @param file - The path of the lock file.
 * @param own - The text of the lock of this process.
 * @param host - The file system calls of the lock.
 */
const releaseLock = (file: string, own: string, host: LockHost): void => {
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

/**
 * The codes of the file system errors for a path that cannot be a folder of this user: a parent of the path is a file, a parent folder denies
 * access to this user, a symbolic link goes to nothing, or symbolic links make a loop.
 */
const NO_FOLDER: ReadonlySet<string | undefined> = new Set([
  "ENOTDIR",
  "EACCES",
  "ENOENT",
  "ELOOP",
]);

/** A path with no symbolic link that the caller follows, and what `lstatSync` gives for it. */
interface FolderEntry {
  path: string;
  stat: Stats;
}

/**
 * Makes the folder `folder` with mode 700 when nothing is at that path, then gives the entry at the path `resolve(folder)`. It gives `undefined`
 * when the file system gives an error of {@link NO_FOLDER}.
 *
 * @param folder - The path of the folder to make and examine.
 * @param resolve - The function that gives the path to examine for the folder.
 * @returns The resolved path and its `lstatSync` entry, or `undefined` when the path cannot be a folder of this user.
 */
const folderEntry = (
  folder: string,
  resolve: (folder: string) => string
): FolderEntry | undefined => {
  try {
    if (lstatSync(folder, { throwIfNoEntry: false }) === undefined) {
      mkdirSync(folder, { mode: 0o700, recursive: true });
    }

    const resolved = resolve(folder);

    return { path: resolved, stat: lstatSync(resolved) };
  } catch (error) {
    // SAFETY: `lstatSync`, `mkdirSync` and `realpathSync` throw a Node.js system error, which has a `code`.
    if (NO_FOLDER.has((error as NodeJS.ErrnoException).code)) {
      return undefined;
    }

    throw error;
  }
};

/**
 * Makes the folder `folder` with mode 700 when it is not there, and gives the path `resolve(folder)`. Throws `path_conflict` with `folder` as
 * `path` when that path is not a folder that this user owns, or when the group or other users can write to it.
 *
 * @param folder - The path of the folder that this user must own.
 * @param resolve - The function that gives the path to examine for the folder.
 * @param uid - The function that gives the user id of this process.
 * @returns The path `resolve(folder)` of the folder.
 */
const requireOwnFolder = (
  folder: string,
  resolve: (folder: string) => string,
  uid: () => number
): string => {
  const entry = folderEntry(folder, resolve);

  if (
    entry === undefined ||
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

/**
 * The folder of the checkout locks, `locks` in the tern-wt folder ({@link ternWtHome}). It makes the two folders with mode 700 when they are not
 * there. Throws `path_conflict` with the folder as `path` when the tern-wt folder or the lock folder is not a folder that this user owns, or when
 * the group or other users can write to it. A different user could then make, move or remove a lock, or replace the lock folder with a different one.
 *
 * The tern-wt folder can be a symbolic link to such a folder. This function reads each link of that path one time, and gives the lock folder
 * with no link in its path. Thus a link that changes after this check does not move the locks. The lock folder cannot be a link. The folders
 * above the tern-wt folder are not examined.
 *
 * @param uid - The function that gives the user id of this process.
 * @returns The path of the lock folder with no symbolic link in it.
 */
const lockFolder = (uid: () => number): string => {
  const home = requireOwnFolder(ternWtHome(), realpathSync, uid);

  return requireOwnFolder(path.join(home, "locks"), (folder) => folder, uid);
};

/**
 * Runs `work` while this process holds the lock of the checkout `name`: the file `<name>.lock` of the lock folder ({@link lockFolder}), which holds
 * the process id of the `create` and the start time of that process. Throws `path_conflict` with the lock file as `path` when a running process
 * holds the lock. A lock of a process that stopped is stale, and this process gets it. When `work` stops, it removes the lock if the lock still
 * holds its text. `create` holds it from the lookup of the checkout to the end of its branch step, so a second `create` does not finish a
 * checkout that this one opens.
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
): Promise<T> => {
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

/**
 * `failed` with `; <detail>` added to its message, and its code and its fields kept. `detail` tells the user what to do with the checkout.
 *
 * @param failed - The error that gets the added text.
 * @param detail - The text that tells the user what to do with the checkout.
 * @returns A new error with the code and fields of `failed` and the longer message.
 */
const withRecovery = (failed: CliError, detail: string): CliError =>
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
): Promise<string> => {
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

/**
 * The commit of the ref `ref` of the checkout at `dir` when the main checkout `main` does not hold it ({@link heldCommits}). Null when it holds it, or when the checkout has no such ref.
 *
 * @param dir - The directory of the checkout.
 * @param main - The directory of the main checkout.
 * @param ref - The full name of the ref to read in the checkout.
 * @returns The commit of the ref when only the checkout holds it, else null.
 */
const commitOnlyInCheckout = async (
  dir: string,
  main: string,
  ref: string
): Promise<string | null> => {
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

/**
 * Copies the ref `start` of `main` into the checkout at `dir`, with its full ref name. A local branch of that name that the checkout has is set
 * to the commit of `main`, also when that is not a fast-forward. A remote-tracking ref of the checkout gets the same copy when the main checkout
 * holds its commit, for example after a force push of the branch. A remote-tracking ref of the checkout that holds a commit that the main
 * checkout does not hold moves only by a fast-forward, so the copy keeps that commit. Git then refuses the copy.
 *
 * The guard of work to lose runs before this copy ({@link guardCheckoutToFinish}). It fetches `origin` in the checkout, and it counts a commit
 * that no remote branch of the checkout holds after that fetch and that the main checkout does not hold. `fetched` is true when that fetch did not fail.
 * Then each ref of the checkout that the fetch writes ({@link originFetches}) holds what `origin` holds, so its commit is not work to lose, and it
 * gets the copy too. An example is a branch that `origin` moved after the fetch of the main checkout, or a fetch of the main checkout that failed.
 * The branch then starts at the commit that a new checkout gets, and `origin` keeps the newer commit. A remote-tracking ref of the checkout can
 * still hold a commit that the main checkout does not hold when the fetch failed, or when the fetch refspecs of `origin` in the checkout do not
 * write that ref, for example in a clone of one branch. The ref then stayed as it was. Git refuses the copy only in these cases.
 *
 * The error is then `git_failed` with the git message, the ref and the commit. It tells the user to push that commit, then to remove the
 * checkout, because a second `create` gets the same refusal. Each other failure of the copy keeps its git error as it is.
 *
 * @param dir - The directory of the checkout.
 * @param main - The directory of the main checkout.
 * @param start - The ref of the main checkout to copy.
 * @param fetched - True when the fetch of `origin` in the checkout did not fail.
 */
const copyStartRef = async (
  dir: string,
  main: string,
  start: string,
  fetched: boolean
): Promise<void> => {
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
): Promise<string[]> => {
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
