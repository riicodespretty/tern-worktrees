import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { poolPath } from "@/commands/create/facts.ts";
import { loadConfig } from "@/config/config.ts";
import type { Config } from "@/config/config.ts";
import { makeTernWtHome, worktreeRoot } from "@/config/paths/paths.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import { commitIfAny, commitOf, gitAt } from "@/git/git.ts";
import {
  linkedGitDirOf,
  linkedMainOf,
  requireRepoRoot,
} from "@/git/layout/layout.ts";
import { ompSettings } from "@/omp/omp.ts";
import { checkoutBackend } from "@/ovnfs/ovnfs.ts";

/**
 * Why `warm` made, moved or kept no pool worktree: `ready` (it is at the commit, or a running `warm` writes it), `created`, `updated` (moved to
 * the commit), `off` (the options file key `pool` is false), `checkout` (ovnfs makes the worktrees), `clone` (omp clone mode makes them) or
 * `submodules` (the repository has a `.gitmodules` file).
 */
export type WarmReason =
  | "ready"
  | "created"
  | "updated"
  | "off"
  | "checkout"
  | "clone"
  | "submodules";

const LOCK_PREFIX = "tern-wt warm ";

const poolStart = async (root: string) =>
  (await commitIfAny(root, "origin/HEAD")) ?? (await commitOf(root, "HEAD"));

const warmed = (pool: string | null, reason: WarmReason) => ({
  reason,
  warmed: pool,
});

const noPoolReason = (config: Config, root: string, clone: boolean) => {
  if (!config.pool) {
    return "off";
  }

  if (checkoutBackend(config) !== null) {
    return "checkout";
  }

  if (existsSync(path.join(root, ".gitmodules"))) {
    return "submodules";
  }

  return clone ? "clone" : null;
};

const lockText = (pool: string) => {
  const gitDir = linkedGitDirOf(pool);

  if (gitDir === null) {
    return null;
  }

  const locked = path.join(gitDir, "locked");

  return existsSync(locked) ? readFileSync(locked, "utf-8") : null;
};

type Sleeper = (ms: number) => Promise<void>;

let sleepFn: Sleeper = sleep;

/** Replaces the wait function of {@link run}, and returns a function that puts the earlier one back. */
export const useSleeper = (next: Sleeper) => {
  const previous = sleepFn;
  sleepFn = next;

  return () => {
    sleepFn = previous;
  };
};

const SECOND_MS = 1000;

const settleIndex = async (pool: string) => {
  const gitDir = linkedGitDirOf(pool);

  if (gitDir === null) {
    throw new CliError("git_failed", `${pool} is not a linked worktree`, {
      path: pool,
    });
  }

  const written = statSync(path.join(gitDir, "index")).mtimeMs;
  const end = (Math.floor(written / SECOND_MS) + 1) * SECOND_MS;

  await sleepFn(Math.max(end - Date.now(), 0));
  await gitAt(pool).run(["update-index", "--refresh"]);
};

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    // SAFETY: `process.kill` throws a Node.js system error, which has a `code`.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const warmLockOf = (pool: string) => {
  const held = lockText(pool);

  return held?.startsWith(LOCK_PREFIX) === true
    ? { running: isRunning(Number(held.slice(LOCK_PREFIX.length))) }
    : null;
};

const registered = async (root: string, pool: string) => {
  const listed = await gitAt(root).must([
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]);

  return listed.split("\0").includes(`worktree ${pool}`);
};

const unlockOwn = async (root: string, pool: string, lock: string) => {
  if (lockText(pool)?.trim() === lock) {
    await gitAt(root).run(["worktree", "unlock", pool]);
  }
};

const writeLocked = async (
  { lock, pool, root }: { lock: string; pool: string; root: string },
  reason: WarmReason,
  write: () => Promise<void>
) => {
  try {
    await write();
    await settleIndex(pool);
  } catch (error) {
    await unlockOwn(root, pool, lock);

    if (warmLockOf(pool)?.running === true) {
      return warmed(pool, "ready");
    }

    throw error;
  }

  await unlockOwn(root, pool, lock);

  return warmed(pool, reason);
};

/**
 * `warm --repo <dir>`: makes sure that the pool worktree `<worktree root>/.pool/<repo>` of the repository is a detached linked worktree at
 * `origin/HEAD`, or at the `HEAD` of the main checkout without `origin/HEAD`, so the next `create` of a linked worktree can use it. It adds
 * the worktree when the folder is missing and checks it out at the commit when its HEAD is a different commit. It finds the worktree by its
 * path, and throws `path_conflict` when the folder is not a worktree of the repository. It can run at all times, and `create` starts it in the
 * background. While it writes the files, the worktree has the git worktree lock `tern-wt warm <pid>`: `git worktree move` refuses a locked
 * worktree, so a `create` in that time uses its fallback. A second `warm` gives `ready` while that process runs, and takes over the lock of a
 * process that stopped, and it unlocks only its own lock. When its `git worktree add` or `git worktree lock` fails while a running `warm`
 * holds the lock of the worktree, it gives `ready` too. It passes `--force` to `git worktree add` only when git has a record of a worktree at the missing
 * folder. Before it unlocks, it waits until the wall-clock second of the index write is over and refreshes the index: git
 * reads each file written in the same second as the index again at each `git status` until it writes the index in a subsequent second. A failed
 * refresh does not fail `warm`. When the repository gets no pool, it removes the pool worktree that an earlier `warm` made.
 *
 * @param args - The command line arguments of `warm`.
 * @returns The path of the pool worktree, or null, and the cause.
 */
export const run = async (args: string[]) => {
  const { repo } = parseArgs({
    args,
    options: { repo: { type: "string" } },
  }).values;

  if (repo === undefined) {
    throw badArgs("--repo is required");
  }

  const config = loadConfig();
  const root = await requireRepoRoot(repo);

  const [wtRoot, probe, commit] = await Promise.all([
    worktreeRoot(),
    ompSettings(root),
    poolStart(root),
  ]);

  const pool = poolPath(wtRoot, root);
  const git = gitAt(root);
  const off = noPoolReason(config, root, probe.settings?.clone === true);

  if (off !== null) {
    if (linkedMainOf(pool) === root) {
      await git.must(["worktree", "remove", "--force", "--force", pool]);
    }

    return warmed(null, off);
  }

  const lock = `${LOCK_PREFIX}${process.pid}`;
  const own = { lock, pool, root };

  if (!lstatSync(pool, { throwIfNoEntry: false })) {
    makeTernWtHome(pool);
    const force = (await registered(root, pool)) ? ["--force"] : [];

    return await writeLocked(own, "created", async () => {
      await git.must([
        "worktree",
        "add",
        "--lock",
        "--reason",
        lock,
        ...force,
        "--detach",
        "--",
        pool,
        commit,
      ]);
    });
  }

  if (linkedMainOf(pool) !== root) {
    throw new CliError(
      "path_conflict",
      `${pool} exists and is not the pool worktree of ${root}`,
      { path: pool }
    );
  }

  const held = warmLockOf(pool);

  if (held?.running === true) {
    return warmed(pool, "ready");
  }

  if (held) {
    await git.must(["worktree", "unlock", pool]);
  }

  if ((await commitOf(pool, "HEAD")) === commit) {
    return warmed(pool, "ready");
  }

  return await writeLocked(own, "updated", async () => {
    await git.must(["worktree", "lock", "--reason", lock, pool]);
    await gitAt(pool).must(["checkout", "--quiet", "--detach", commit]);
  });
};
