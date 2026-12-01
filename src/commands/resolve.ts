import path from 'node:path';
import { parseArgs } from 'node:util';
import { repoRoot } from '../git.ts';
import { readOrigin } from '../github.ts';
import { inspectItems } from '../inspection-pool.ts';
import { expandHome } from '../paths.ts';

/** The repository that holds a directory, with null values when the directory is not in a repository. */
export interface ResolvedDir {
  dir: string;
  root: string | null;
  name: string | null;
  owner: string | null;
}

const resolveDir = async (dir: string): Promise<ResolvedDir> => {
  const root = await repoRoot(expandHome(dir));
  if (root === null) {
    return { dir, name: null, owner: null, root: null };
  }
  const { github } = await readOrigin(root);
  return { dir, name: path.basename(root), owner: github?.owner ?? null, root };
};

/**
 * `resolve <dir>...`: the repository root, name and GitHub owner of each directory. A leading `~` is the home
 * directory, and `dir` gives the directory as passed. Each distinct directory resolves once, at most 8 at the same time.
 */
export const run = async (args: string[]): Promise<{ repos: ResolvedDir[] }> => {
  const { positionals } = parseArgs({ allowPositionals: true, args, options: {} });
  const unique = [...new Set(positionals)];
  const resolved = await inspectItems(unique, resolveDir);
  return { repos: positionals.map(dir => resolved[unique.indexOf(dir)]) };
};
