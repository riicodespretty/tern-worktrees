import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { expandHome } from "@/config/paths/paths.ts";
import { repoKey } from "@/core/repo-ref/repo-ref.ts";
import { repoRoot } from "@/git/layout/layout.ts";
import { readOrigin } from "@/github/github.ts";
import { knownCheckouts, sourceDirOf } from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

const resolveDir = async (all: readonly OvnfsCheckout[], dir: string) => {
  const root = await repoRoot(sourceDirOf(all, expandHome(dir)));

  if (root === null) {
    return { dir, name: null, origin: null, owner: null, root: null };
  }

  const { github } = await readOrigin(root);
  const name = path.basename(root);
  const origin = github === null ? null : repoKey(github);
  const owner = github?.owner ?? null;

  return { dir, name, origin, owner, root };
};

/**
 * `resolve <dir>...`: for each directory, the root and name of its repository, and the GitHub owner and origin. `dir` is the
 * directory as passed, and a leading `~` means the home directory. A directory that is passed more than once is resolved only
 * once, and at most 8 processes run at the same time.
 *
 * A directory in an ovnfs checkout resolves to the main checkout of the folder that ovnfs opened the checkout on. For a
 * directory outside a repository, all values other than `dir` are null. `origin` is the name with owner of the GitHub repository
 * that the `origin` remote names, in lowercase, or null for a repository without a GitHub `origin`.
 *
 * @param args - The arguments of the command: the directories to resolve.
 * @returns An object with `repos`, which contains one resolved repository for each directory in the order of the arguments.
 */
export const run = async (args: string[]) => {
  const { positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {},
  });

  const all = await knownCheckouts(loadConfig());
  const unique = [...new Set(positionals)];

  const resolved = await Promise.all(
    unique.map(async (dir) => await resolveDir(all, dir))
  );

  return { repos: positionals.map((dir) => resolved[unique.indexOf(dir)]) };
};
