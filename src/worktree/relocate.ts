import { cpSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { makeTernWtHome } from "@/config/paths.ts";
import { CliError } from "@/core/proc.ts";
import { gitMust, gitRun } from "@/git/git.ts";
import type { Worktree } from "@/git/git.ts";
import { updateSubmodules } from "@/git/submodules.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

/** The main checkout `root` of the repository, and the path segments that the options file lists as `rebuildable` for it. */
export interface RelocateSite {
  rebuildable: readonly string[];
  root: string;
}

/** The branch of the worktree and the path that it moves to. */
export interface RelocateTarget {
  branch: string;
  path: string;
}

/** What a relocation gives: the hard-to-rebuild files that a rebuild copied into the worktree, and the warnings of the relocation. */
export interface Relocated {
  carried: string[];
  warnings: string[];
}

/** The hard-to-rebuild files of the first worktree, and the temporary folder that keeps their copies. */
interface Carry {
  files: string[];
  staging: string;
}

/** What `moveOrClear` gives when git refused the move and the first worktree is gone: the carried files and the first line of the refusal. */
interface Cleared {
  carry: Carry;
  refusal: string;
}

/**
 * Copies the file, symbolic link or folder `from` to `to`. A symbolic link stays a link with the same target text. A folder is a folder entry of
 * the work to lose, which ends with `/`, and the copy holds all of it, with its symbolic links kept the same way.
 *
 * @param from - The path of the file, symbolic link or folder to copy.
 * @param to - The path that gets the copy.
 */
const copyEntry = (from: string, to: string): void => {
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
};

const copyAll = (from: string, to: string, files: string[]): void => {
  for (const file of files) {
    copyEntry(path.join(from, file), path.join(to, file));
  }
};

/**
 * Copies each staged file of `carry` into the worktree at `dir`, and adds a warning to `warnings` for each file that the worktree has. Gives the copied files.
 *
 * @param carry - The carried files and the staging folder that holds their copies.
 * @param dir - The folder of the new worktree.
 * @param warnings - The list of warnings that gets a warning for each file that the worktree has.
 * @returns The files that the function copied into the worktree.
 */
const unstage = (carry: Carry, dir: string, warnings: string[]): string[] => {
  const carried: string[] = [];

  for (const file of carry.files) {
    const to = path.join(dir, file);

    if (lstatSync(to, { throwIfNoEntry: false })) {
      warnings.push(
        `not carried: ${file} exists in the new worktree; the old copy stays in ${carry.staging}`
      );
      continue;
    }

    copyEntry(path.join(carry.staging, file), to);
    carried.push(file);
  }

  if (carried.length === carry.files.length) {
    rmSync(carry.staging, { recursive: true });
  }

  return carried;
};

const withStaging = (error: Error, staging: string): CliError => {
  const [code, extra] =
    error instanceof CliError
      ? [error.code, error.extra]
      : (["git_failed", {}] as const);

  return new CliError(
    code,
    `${error.message}; the carried files stay in ${staging}`,
    { ...extra, staging }
  );
};

/**
 * Runs `step`, and adds the staging folder of `carry` to each error that it throws.
 *
 * @param carry - The carried files and the staging folder that holds their copies.
 * @param step - The step to run after the files are staged.
 * @returns The value that `step` gives.
 */
const afterStaging = async <T>(
  carry: Carry,
  step: () => Promise<T>
): Promise<T> => {
  try {
    return await step();
  } catch (error) {
    // SAFETY: the steps after staging throw a CliError, or an Error from node:fs.
    throw withStaging(error as Error, carry.staging);
  }
};

const moveOrClear = async (
  site: RelocateSite,
  target: RelocateTarget,
  existing: Worktree
): Promise<Cleared | null> => {
  const moved = await gitRun(
    site.root,
    "worktree",
    "move",
    existing.path,
    target.path
  );

  if (moved.status === 0) {
    return null;
  }

  const files = await guardWorkToLose(
    existing.path,
    "recreating",
    site.root,
    site.rebuildable
  );

  const carry: Carry = {
    files,
    staging: mkdtempSync(path.join(tmpdir(), "tern-wt-carry-")),
  };

  await afterStaging(carry, async () => {
    copyAll(existing.path, carry.staging, carry.files);
    await gitMust(
      site.root,
      "worktree",
      "remove",
      "--force",
      "--force",
      existing.path
    );
  });
  const [refusal] = moved.stderr.split("\n");

  return { carry, refusal };
};

/**
 * Adds the worktree of `target` again with `addAgain` after `moveOrClear` removed it, updates its submodules, then copies the carried files into it.
 *
 * @param site - The main checkout of the repository and its `rebuildable` path segments.
 * @param target - The branch of the worktree and the path that it moves to.
 * @param cleared - The carried files and the first line of the refusal of git.
 * @param addAgain - The step that adds the worktree of `target` again with plain git.
 * @returns The carried files and the warnings of the relocation.
 */
const rebuild = async (
  site: RelocateSite,
  target: RelocateTarget,
  cleared: Cleared,
  addAgain: () => Promise<void>
): Promise<Relocated> =>
  await afterStaging(cleared.carry, async () => {
    await addAgain();

    const warnings = [
      `recreated: git worktree move refused (${cleared.refusal})`,
      ...(await updateSubmodules(site.root, target.path)),
    ];

    const carried = unstage(cleared.carry, target.path, warnings);

    return { carried, warnings };
  });

/**
 * Moves the worktree `existing` to the path of `target`, or rebuilds it there when git refuses the move: it stages the hard-to-rebuild files,
 * removes the first worktree, runs `addAgain` to add the worktree of `target` with plain git, and copies the staged files into it. It unlocks a
 * locked worktree first, and locks it again when it stops before the move. The caller checks that the path of `target` is free.
 *
 * @param site - The main checkout of the repository and its `rebuildable` path segments.
 * @param target - The branch of the worktree and the path that it moves to.
 * @param existing - The worktree to move.
 * @param addAgain - The step that adds the worktree of `target` with plain git when git refuses the move.
 * @returns The carried files and the warnings of the relocation.
 */
export const relocate = async (
  site: RelocateSite,
  target: RelocateTarget,
  existing: Worktree,
  addAgain: () => Promise<void>
): Promise<Relocated> => {
  makeTernWtHome(target.path);
  mkdirSync(path.dirname(target.path), { recursive: true });
  const lockReason = existing.locked;

  if (lockReason !== null) {
    await gitMust(site.root, "worktree", "unlock", existing.path);
  }

  let cleared: Cleared | null;

  try {
    cleared = await moveOrClear(site, target, existing);
  } catch (error) {
    if (lockReason !== null) {
      await gitMust(
        site.root,
        "worktree",
        "lock",
        "--reason",
        lockReason,
        existing.path
      );
    }

    throw error;
  }

  if (cleared === null) {
    return {
      carried: [],
      warnings: await updateSubmodules(site.root, target.path),
    };
  }

  return await rebuild(site, target, cleared, addAgain);
};
