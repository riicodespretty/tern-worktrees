import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";

import { CliError, isJsonObject, isString, run } from "@/core/proc/proc.ts";

/** The omp settings that `tern-wt` reads: `base`, the string `worktree.base`, and `clone`, true when `worktree.clone` is true. */
export interface OmpSettings {
  base: string | null;
  clone: boolean;
}

/** What {@link ompSettings} found: the omp binary or null, and the settings, or a warning that tells why they are null. */
export type OmpProbe =
  | { omp: null; settings: null; warning: null }
  | { omp: string; settings: null; warning: string }
  | { omp: string; settings: OmpSettings; warning: null };

interface OmpListing {
  "worktree.base"?: { value?: unknown } | null;
  "worktree.clone"?: { value?: unknown } | null;
}

/** Tells if `file` is a regular file, or a link to one, that the user can run. */
export const isExecutableFile = (file: string) => {
  try {
    accessSync(file, constants.X_OK);

    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The executable `$<envVar>` when it is set and not empty, else `name` in the absolute directories of `PATH`, else null. */
export const findExecutable = (envVar: string, name: string) => {
  const configured = process.env[envVar];

  const candidates =
    configured !== undefined && configured !== ""
      ? [configured]
      : process.env.PATH?.split(path.delimiter)
          .filter((dir) => path.isAbsolute(dir))
          .map((dir) => path.join(dir, name));

  return candidates?.find(isExecutableFile) ?? null;
};

/** The omp binary: `$TERN_WT_OMP`, else `omp` on `PATH`, else null. */
export const findOmp = () => findExecutable("TERN_WT_OMP", "omp");

const parseSettings = (stdout: string) => {
  try {
    const parsed: unknown = JSON.parse(stdout);

    if (!isJsonObject(parsed)) {
      return null;
    }

    // SAFETY: `?.value` reads each JSON value without a throw.
    const listing = parsed as OmpListing;
    const base = listing["worktree.base"]?.value;

    return {
      base: isString(base) ? base : null,
      clone: listing["worktree.clone"]?.value === true,
    };
  } catch {
    return null;
  }
};

/** The omp settings of the project at `cwd`, from `omp config list --json`. A failure gives null settings and a warning. */
export const ompSettings = async (cwd: string) => {
  const omp = findOmp();

  if (omp === null) {
    return { omp: null, settings: null, warning: null };
  }

  const result = await run([omp, "config", "list", "--json"], { cwd });

  if (result.status !== 0) {
    const reason = result.stderr.trim() || `exit ${result.status}`;

    return {
      omp,
      settings: null,
      warning: `omp config list failed: ${reason}`,
    };
  }

  const settings = parseSettings(result.stdout);

  if (settings === null) {
    return {
      omp,
      settings: null,
      warning: "omp config list printed no JSON object",
    };
  }

  return { omp, settings, warning: null };
};

/** Runs `omp worktree add -q -C <repo> <args>` and gives each line of its standard error as a warning. Throws `git_failed` when it fails. */
export const ompWorktreeAdd = async (
  omp: string,
  repo: string,
  args: string[]
) => {
  const result = await run([omp, "worktree", "add", "-q", "-C", repo, ...args]);

  if (result.status !== 0) {
    throw new CliError(
      "git_failed",
      result.stderr.trim() || `omp worktree add exited ${result.status}`
    );
  }

  return result.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => `omp: ${line}`);
};
