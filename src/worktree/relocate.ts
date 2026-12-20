import { cpSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { makeTernWtHome } from "@/config/paths/paths.ts";
import { CliError } from "@/core/proc/proc.ts";
import { git } from "@/git/git.ts";
import { updateSubmodules } from "@/git/submodules/submodules.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";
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

interface Carry {
  files: string[];
  staging: string;
}

interface Cleared {
  carry: Carry;
  refusal: string;
}

const copyEntry = (from: string, to: string) => {
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
};

const copyAll = (from: string, to: string, files: string[]) => {
  for (const file of files) {
    copyEntry(path.join(from, file), path.join(to, file));
  }
};

const unstage = (carry: Carry, dir: string, warnings: string[]) => {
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

const withStaging = (error: Error, staging: string) => {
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

const afterStaging = async <T>(carry: Carry, step: () => Promise<T>) => {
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
) => {
  const moved = await git.run([
    "-C",
    site.root,
    "worktree",
    "move",
    existing.path,
    target.path,
  ]);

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
    await git.must([
      "-C",
      site.root,
      "worktree",
      "remove",
      "--force",
      "--force",
      existing.path,
    ]);
  });
  const [refusal] = moved.stderr.split("\n");

  return { carry, refusal };
};

const rebuild = async (
  site: RelocateSite,
  target: RelocateTarget,
  cleared: Cleared,
  addAgain: () => Promise<void>
) =>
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
 * The copy of a symbolic link stays a link with the same target text. A folder entry of the work to lose ends with `/`, and its copy holds all
 * of it, with its symbolic links kept the same way. A staged file that is in the new worktree before the copy stays as the worktree has it, with a
 * warning. Each error after the files are staged gets the path of the staging folder, so the user can get the files back.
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
) => {
  makeTernWtHome(target.path);
  mkdirSync(path.dirname(target.path), { recursive: true });
  const lockReason = existing.locked;

  if (lockReason !== null) {
    await git.must(["-C", site.root, "worktree", "unlock", existing.path]);
  }

  let cleared: Cleared | null;

  try {
    cleared = await moveOrClear(site, target, existing);
  } catch (error) {
    if (lockReason !== null) {
      await git.must([
        "-C",
        site.root,
        "worktree",
        "lock",
        "--reason",
        lockReason,
        existing.path,
      ]);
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
