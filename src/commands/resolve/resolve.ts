import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { expandHome } from "@/config/paths/paths.ts";
import { inspectItems } from "@/core/inspection-pool.ts";
import { repoKey } from "@/core/repo-ref/repo-ref.ts";
import { repoRoot } from "@/git/layout/layout.ts";
import { readOrigin } from "@/github/github.ts";
import { knownCheckouts, sourceDirOf } from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

/**
 * The repository that holds a directory, with null values when the directory is not in a repository. `origin` is the name with owner of the
 * GitHub repository that the `origin` remote names, in lowercase, or null for a repository without a GitHub `origin`.
 */
export interface ResolvedDir {
  dir: string;
  root: string | null;
  name: string | null;
  origin: string | null;
  owner: string | null;
}

const resolveDir = async (all: readonly OvnfsCheckout[], dir: string) => {
  const root = await repoRoot(sourceDirOf(all, expandHome(dir)));

  if (root === null) {
    return {
      dir,
      name: null,
      origin: null,
      owner: null,
      root: null,
    } satisfies ResolvedDir;
  }

  const { github } = await readOrigin(root);
  const name = path.basename(root);
  const origin = github === null ? null : repoKey(github);
  const owner = github?.owner ?? null;

  return { dir, name, origin, owner, root } satisfies ResolvedDir;
};

/**
 * `resolve <dir>...`: for each directory, the root and name of its repository, and the GitHub owner and origin. A leading `~` is the home
 * directory, and `dir` gives the directory as passed. Each distinct directory resolves once, at most 8 at the same time.
 * A dir in an ovnfs checkout gives the main checkout of the folder that ovnfs opened the checkout on.
 *
 * @param args - The arguments of the command, which hold the directories to resolve.
 * @returns An object with `repos`, which holds one resolved repository for each directory in the order of the arguments.
 */
export const run = async (args: string[]) => {
  const { positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {},
  });

  const all = await knownCheckouts(loadConfig());
  const unique = [...new Set(positionals)];

  const resolved = await inspectItems(
    unique,
    async (dir) => await resolveDir(all, dir)
  );

  return { repos: positionals.map((dir) => resolved[unique.indexOf(dir)]) };
};
