import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.ts';
import { repoRoot } from '../git.ts';
import { readOrigin } from '../github.ts';
import { inspectItems } from '../inspection-pool.ts';
import { knownCheckouts, sourceDirOf } from '../ovnfs.ts';
import type { OvnfsCheckout } from '../ovnfs.ts';
import { expandHome } from '../paths.ts';
import { repoKey } from '../repo-ref.ts';

/** The repository that holds a directory, with null values when the directory is not in a repository. `origin` is the GitHub name with owner of its `origin` in lowercase, or null. */
export interface ResolvedDir {
  dir: string;
  root: string | null;
  name: string | null;
  origin: string | null;
  owner: string | null;
}

const resolveDir = async (all: readonly OvnfsCheckout[], dir: string): Promise<ResolvedDir> => {
  const root = await repoRoot(sourceDirOf(all, expandHome(dir)));
  if (root === null) {
    return { dir, name: null, origin: null, owner: null, root: null };
  }
  const { github } = await readOrigin(root);
  return { dir, name: path.basename(root), origin: github === null ? null : repoKey(github), owner: github?.owner ?? null, root };
};

/**
 * `resolve <dir>...`: the repository root, name, GitHub owner and GitHub origin of each directory. A leading `~` is the home
 * directory, and `dir` gives the directory as passed. Each distinct directory resolves once, at most 8 at the same time.
 * A dir in an ovnfs checkout gives the main checkout of the repository of the folder that the checkout was opened on.
 */
export const run = async (args: string[]): Promise<{ repos: ResolvedDir[] }> => {
  const { positionals } = parseArgs({ allowPositionals: true, args, options: {} });
  const all = await knownCheckouts(loadConfig());
  const unique = [...new Set(positionals)];
  const resolved = await inspectItems(unique, async dir => await resolveDir(all, dir));
  return { repos: positionals.map(dir => resolved[unique.indexOf(dir)]) };
};
