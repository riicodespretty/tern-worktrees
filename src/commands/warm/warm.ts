import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { poolPath } from "@/commands/create/facts.ts";
import { loadConfig } from "@/config/config.ts";
import { makeTernWtHome, worktreeRoot } from "@/config/paths/paths.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import { commitIfAny, commitOf, gitAt } from "@/git/git.ts";
import { linkedMainOf, requireRepoRoot } from "@/git/layout/layout.ts";
import { ompSettings } from "@/omp/omp.ts";
import { checkoutBackend } from "@/ovnfs/ovnfs.ts";

/**
 * Why `warm` made, moved or kept no pool worktree: `ready` (it is at the commit), `created`, `updated` (moved to the commit), `off` (the
 * options file key `pool` is false), `checkout` (ovnfs makes the worktrees), `clone` (omp clone mode makes them) or `submodules` (the
 * repository has a `.gitmodules` file).
 */
export type WarmReason =
  | "ready"
  | "created"
  | "updated"
  | "off"
  | "checkout"
  | "clone"
  | "submodules";

const poolStart = async (root: string) =>
  (await commitIfAny(root, "origin/HEAD")) ?? (await commitOf(root, "HEAD"));

const warmed = (pool: string | null, reason: WarmReason) => ({
  reason,
  warmed: pool,
});

/**
 * `warm --repo <dir>`: makes sure that the pool worktree `<worktree root>/.pool/<repo>` of the repository is a detached linked worktree at
 * `origin/HEAD`, or at the `HEAD` of the main checkout without `origin/HEAD`, so the next `create` of a linked worktree can use it. It adds
 * the worktree when the folder is missing and checks it out at the commit when its HEAD is a different commit. It finds the worktree by its
 * path, and throws `path_conflict` when the folder is not a worktree of the repository. It can run at all times, and `create` starts it in the
 * background. While it writes the files, the worktree has a git worktree lock: `git worktree move` refuses a locked worktree, so a `create` in
 * that time uses its fallback.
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

  if (!config.pool) {
    return warmed(null, "off");
  }

  if (checkoutBackend(config) !== null) {
    return warmed(null, "checkout");
  }

  const root = await requireRepoRoot(repo);

  if (existsSync(path.join(root, ".gitmodules"))) {
    return warmed(null, "submodules");
  }

  const [wtRoot, probe, commit] = await Promise.all([
    worktreeRoot(),
    ompSettings(root),
    poolStart(root),
  ]);

  if (probe.settings?.clone === true) {
    return warmed(null, "clone");
  }

  const pool = poolPath(wtRoot, root);

  const git = gitAt(root);

  if (!lstatSync(pool, { throwIfNoEntry: false })) {
    makeTernWtHome(pool);
    await git.must([
      "worktree",
      "add",
      "--lock",
      "--force",
      "--detach",
      "--",
      pool,
      commit,
    ]);
    await gitAt(pool).run(["update-index", "-q", "--refresh"]);
    await git.must(["worktree", "unlock", pool]);

    return warmed(pool, "created");
  }

  if (linkedMainOf(pool) !== root) {
    throw new CliError(
      "path_conflict",
      `${pool} exists and is not the pool worktree of ${root}`,
      { path: pool }
    );
  }

  if ((await commitOf(pool, "HEAD")) === commit) {
    return warmed(pool, "ready");
  }

  await git.must(["worktree", "lock", pool]);

  try {
    await gitAt(pool).must(["checkout", "--quiet", "--detach", commit]);
  } finally {
    await git.run(["worktree", "unlock", pool]);
  }

  return warmed(pool, "updated");
};
