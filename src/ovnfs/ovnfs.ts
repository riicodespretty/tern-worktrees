import path from "node:path";

import type { Config } from "@/config/config.ts";
import {
  isUnder,
  pathConflict,
  realpathOfExistingPart,
} from "@/config/paths.ts";
import { inspectItems } from "@/core/inspection-pool.ts";
import { isJsonObject, isString } from "@/core/json.ts";
import { CliError, must } from "@/core/proc.ts";
import { currentBranch, gitMust } from "@/git/git.ts";
import { findExecutable } from "@/omp/omp.ts";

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

const NO_LIST = "ovnfs ls --json printed no list of checkouts";

const NO_MOUNT = "ovnfs status --json printed no mount";

/**
 * The ovnfs binary: `$TERN_WT_OVNFS` when it is set and not empty, else `ovnfs` from the absolute directories of `PATH`. Null when that file is not an executable file.
 *
 * @returns The path of the ovnfs binary, or null when no executable file is found.
 */
export const findOvnfs = (): string | null =>
  findExecutable("TERN_WT_OVNFS", "ovnfs");

/**
 * The ovnfs binary when the options file `config` says `checkout: "auto"` and the binary is found. Else null, and `tern-wt` makes linked worktrees.
 *
 * @param config - The values of the options file of `tern-wt`.
 * @returns The path of the ovnfs binary, or null when `tern-wt` makes linked worktrees.
 */
export const checkoutBackend = (config: Config): string | null =>
  config.checkout === "auto" ? findOvnfs() : null;

/**
 * `text` in the form that ovnfs accepts in a checkout name: lowercase, with each character that is not in `[a-z0-9._-]` made `-`.
 *
 * @param text - The text to put in a checkout name.
 * @returns The text in lowercase with each character not in `[a-z0-9._-]` made `-`.
 */
const checkoutPart = (text: string): string =>
  text.toLowerCase().replaceAll(/[^a-z0-9._-]/gu, "-");

/**
 * The name of the checkout of `branch`: `<repo>-<slug>`, where `<repo>` is the folder name of the main checkout `main` and `<slug>` is the branch.
 * The name is lowercase, and each character that ovnfs refuses, not in `[a-z0-9._-]`, becomes `-`, so each `/` of the branch becomes `-` as in a linked worktree.
 *
 * @param main - The path of the main checkout.
 * @param branch - The branch of the checkout.
 * @returns The checkout name in the form `<repo>-<slug>`.
 */
export const checkoutName = (main: string, branch: string): string =>
  checkoutPart(`${path.basename(main)}-${branch}`);

/**
 * Tells if `entry` has a string `name`, `path` and `source` and a boolean `git`.
 *
 * @param entry - One entry of the output of `ovnfs ls --json`.
 * @returns True when `entry` has all the fields of a checkout with the correct types.
 */
const isCheckout = (entry: RawCheckout): entry is OvnfsCheckout =>
  typeof entry.git === "boolean" &&
  isString(entry.name) &&
  isString(entry.path) &&
  isString(entry.source);

/**
 * The `checkouts` array of the output of `ovnfs ls --json`. Throws `ovnfs_failed` for output that is not JSON, with the message of the JSON
 * parser after `: `, and for `null` or JSON with no `checkouts` array.
 *
 * @param stdout - The standard output of `ovnfs ls --json`.
 * @returns The entries of the `checkouts` array.
 */
const parseList = (stdout: string): unknown[] => {
  let parsed: RawList | null;

  try {
    // SAFETY: `ovnfs ls --json` prints an object. JSON of a different type gives no `checkouts` array below.
    parsed = JSON.parse(stdout) as RawList | null;
  } catch (error) {
    // SAFETY: `JSON.parse` throws a SyntaxError only.
    throw new CliError(
      "ovnfs_failed",
      `${NO_LIST}: ${(error as SyntaxError).message}`
    );
  }

  const checkouts = parsed?.checkouts;

  if (!Array.isArray(checkouts)) {
    throw new CliError("ovnfs_failed", NO_LIST);
  }

  return checkouts;
};

/**
 * Each entry of `ovnfs ls --json` with a string `name`, `path` and `source` and a boolean `git`, also a checkout that is not a git checkout,
 * so a caller sees each name in use. Throws `ovnfs_failed` when ovnfs fails or prints no list of checkouts.
 *
 * @param bin - The path of the ovnfs binary.
 * @returns The checkouts that ovnfs lists.
 */
export const listCheckouts = async (bin: string): Promise<OvnfsCheckout[]> =>
  parseList(await must([bin, "ls", "--json"], "ovnfs_failed"))
    .filter(isJsonObject)
    .filter(isCheckout)
    .map(({ git, name, path: dir, source }) => ({
      git,
      name,
      source,
      path: dir,
    }));

/**
 * The checkouts of {@link listCheckouts} when {@link checkoutBackend} gives a binary for `config`. Else none, and no ovnfs process starts.
 *
 * @param config - The values of the options file of `tern-wt`.
 * @returns The checkouts that ovnfs lists, or an empty list when there is no ovnfs binary to use.
 */
export const knownCheckouts = async (
  config: Config
): Promise<OvnfsCheckout[]> => {
  const bin = checkoutBackend(config);

  return bin === null ? [] : await listCheckouts(bin);
};

/**
 * The start of the name of each managed checkout of the main checkout `main`: its folder name and `-`, as {@link checkoutName} writes it.
 *
 * @param main - The path of the main checkout.
 * @returns The folder name of `main` and `-`, in the form of a checkout name.
 */
export const managedPrefix = (main: string): string =>
  checkoutPart(`${path.basename(main)}-`);

/**
 * Tells if `entry` is a managed checkout of the main checkout `main`: a git checkout with a name that starts with {@link managedPrefix} of `main`
 * and a `source` with the real path of `main`. A `source` that is not on disk does not make it throw.
 *
 * @param entry - The checkout to check.
 * @param main - The path of the main checkout.
 * @returns True when `entry` is a managed checkout of `main`.
 */
export const isManagedCheckout = (
  entry: OvnfsCheckout,
  main: string
): boolean =>
  entry.git &&
  entry.name.startsWith(managedPrefix(main)) &&
  realpathOfExistingPart(entry.source) === realpathOfExistingPart(main);

/**
 * The managed checkouts of the main checkout `main` ({@link isManagedCheckout}).
 *
 * @param all - The checkouts to filter.
 * @param main - The path of the main checkout.
 * @returns The checkouts of `all` that are managed checkouts of `main`.
 */
export const managedCheckouts = (
  all: readonly OvnfsCheckout[],
  main: string
): OvnfsCheckout[] => all.filter((entry) => isManagedCheckout(entry, main));

/**
 * The checkout that holds `dir`: its path is `dir` or a parent folder of `dir`. Null when no checkout holds `dir`.
 *
 * @param all - The checkouts to search.
 * @param dir - The folder to find a checkout for.
 * @returns The checkout that holds `dir`, or null when no checkout holds it.
 */
export const checkoutContaining = (
  all: readonly OvnfsCheckout[],
  dir: string
): OvnfsCheckout | null =>
  all.find((entry) => isUnder(dir, entry.path)) ?? null;

const sourceDirFrom = (
  all: readonly OvnfsCheckout[],
  dir: string,
  seen: ReadonlySet<string>
): string => {
  const checkout = checkoutContaining(all, dir);

  return checkout === null || seen.has(checkout.path)
    ? dir
    : sourceDirFrom(all, checkout.source, new Set([...seen, checkout.path]));
};

/**
 * The folder that gives the repository of `dir`. When a checkout of `all` holds `dir`, it is the folder that ovnfs opened that checkout on,
 * and when that folder is in a checkout too, it follows that checkout the same way. Else it is `dir`.
 * When the walk comes back to a checkout that it saw before, for example when two records name each other as source, it stops at the folder
 * that it has, and git resolves that folder.
 *
 * @param all - The checkouts that ovnfs lists.
 * @param dir - The folder to find the source folder for.
 * @returns The folder that gives the repository of `dir`.
 */
export const sourceDirOf = (
  all: readonly OvnfsCheckout[],
  dir: string
): string => sourceDirFrom(all, dir, new Set());

/** The HEAD of a checkout at `path`: its branch, null when HEAD is detached, and `date`, the commit time of HEAD in seconds, 0 when git cannot read it. */
export interface CheckoutHead {
  branch: string | null;
  date: number;
  path: string;
}

/**
 * The commit time of `HEAD` of the repository at `dir` in seconds, or 0 when git cannot read it, for example for a `HEAD` with no commit.
 *
 * @param dir - The directory of the repository.
 * @returns The commit time of `HEAD` in seconds, or 0 when git cannot read it.
 */
const headTime = async (dir: string): Promise<number> => {
  try {
    return Number(await gitMust(dir, "log", "-1", "--format=%ct", "HEAD"));
  } catch {
    return 0;
  }
};

const readHead = async (checkout: OvnfsCheckout): Promise<CheckoutHead> => {
  const branch = await currentBranch(checkout.path);

  return { branch, date: await headTime(checkout.path), path: checkout.path };
};

/**
 * The HEAD of each checkout of `checkouts`, in that order, at most 8 read at the same time.
 *
 * @param checkouts - The checkouts to read the HEAD of.
 * @returns The HEAD of each checkout, in the order of `checkouts`.
 */
export const checkoutHeads = async (
  checkouts: readonly OvnfsCheckout[]
): Promise<CheckoutHead[]> => await inspectItems(checkouts, readHead);

const parseMount = (stdout: string): string => {
  try {
    // SAFETY: `ovnfs status --json` prints an object. Output that is not JSON, `null`, or no string `mount` throws, and the catch gives `ovnfs_failed`.
    const { mount } = JSON.parse(stdout) as RawStatus;

    if (isString(mount)) {
      return mount;
    }

    throw new TypeError(NO_MOUNT);
  } catch {
    throw new CliError("ovnfs_failed", NO_MOUNT);
  }
};

/**
 * The folder that holds the checkouts: the `mount` that `ovnfs status --json` prints, also before the first checkout. Throws `ovnfs_failed` when ovnfs fails or prints no mount.
 *
 * @param bin - The path of the ovnfs binary.
 * @returns The path of the folder that holds the checkouts.
 */
export const checkoutMount = async (bin: string): Promise<string> =>
  parseMount(await must([bin, "status", "--json"], "ovnfs_failed"));

/**
 * Runs `ovnfs new <main> --name <name> --rev <commit>` and returns the path that ovnfs prints last.
 * Throws `ovnfs_failed` when ovnfs fails or prints no path.
 *
 * @param bin - The path of the ovnfs binary.
 * @param main - The path of the main checkout that ovnfs opens the checkout on.
 * @param name - The name of the new checkout.
 * @param commit - The commit that the new checkout starts at.
 * @returns The path of the new checkout that ovnfs prints last.
 */
export const openCheckout = async (
  bin: string,
  main: string,
  name: string,
  commit: string
): Promise<string> => {
  const stdout = await must(
    [bin, "new", main, "--name", name, "--rev", commit],
    "ovnfs_failed"
  );

  const printed = stdout.slice(stdout.trimEnd().lastIndexOf("\n") + 1).trim();

  if (printed === "") {
    throw new CliError("ovnfs_failed", "ovnfs new printed no path");
  }

  return printed;
};

/**
 * Runs `ovnfs rm --force <name>`. `--force` skips the check of ovnfs, so the caller checks for work to lose first. Throws `ovnfs_failed` when ovnfs fails.
 *
 * @param bin - The path of the ovnfs binary.
 * @param name - The name of the checkout to remove.
 */
export const removeCheckout = async (
  bin: string,
  name: string
): Promise<void> => {
  await must([bin, "rm", "--force", name], "ovnfs_failed");
};

/**
 * Each managed checkout of `main` by the branch of its HEAD, at most 8 read at the same time. The name of the checkout does not count. A
 * detached checkout has no entry, and of two checkouts on one branch, the first of `all` counts. `create` and `create --issue` read the branch of
 * a checkout with it, and `branches` also reads the branch of a checkout from its HEAD.
 *
 * @param all - The checkouts that ovnfs lists.
 * @param main - The path of the main checkout.
 * @returns A map from each branch to the managed checkout on that branch.
 */
export const checkoutsByBranch = async (
  all: readonly OvnfsCheckout[],
  main: string
): Promise<Map<string, OvnfsCheckout>> => {
  const managed = managedCheckouts(all, main);

  const heads = await inspectItems(
    managed,
    async (checkout) => await currentBranch(checkout.path)
  );

  const onBranch = managed.flatMap((checkout, index) => {
    const branch = heads[index];

    return branch === null ? [] : [[branch, checkout] as const];
  });

  return new Map(onBranch.toReversed());
};

/** A checkout that `create` uses for a branch: `reuse`, a checkout on the branch, or `left`, a detached checkout that an earlier `create` left. */
export type BranchCheckout = { reuse: OvnfsCheckout } | { left: OvnfsCheckout };

/**
 * Gives the checkout that `create` uses for `branch`: the checkout of {@link checkoutsByBranch} on `branch` to reuse, else the managed checkout
 * of `main` with the name `name` and a detached HEAD to finish. Gives null when there is no such checkout. Throws `path_conflict` when a
 * different checkout has the name `name`: one on a different branch, or one that `tern-wt` does not manage for `main`.
 *
 * @param all - The checkouts that ovnfs lists.
 * @param main - The path of the main checkout.
 * @param name - The checkout name for `branch`.
 * @param branch - The branch that `create` makes a checkout for.
 * @returns The checkout to reuse or to finish, or null when there is no such checkout.
 */
export const reusableCheckout = async (
  all: readonly OvnfsCheckout[],
  main: string,
  name: string,
  branch: string
): Promise<BranchCheckout | null> => {
  const byBranch = await checkoutsByBranch(all, main);
  const onBranch = byBranch.get(branch);

  if (onBranch) {
    return { reuse: onBranch };
  }

  const taken = all.find((checkout) => checkout.name === name);

  if (!taken) {
    return null;
  }

  if (
    managedCheckouts(all, main).includes(taken) &&
    (await currentBranch(taken.path)) === null
  ) {
    return { left: taken };
  }

  throw pathConflict(taken.path, branch);
};
