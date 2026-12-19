import { writeFileSync } from "node:fs";
import path from "node:path";

/** Runs git in `cwd` and returns its `stdout`. */
export type Git = (cwd: string, ...args: string[]) => Promise<string>;

/** A clone of a bare `origin`, with one commit on `main` and `origin/HEAD` set. */
export interface RepoFixture {
  origin: string;
  dir: string;
  pushBranch: (name: string) => Promise<void>;
}

/**
 * Builds a {@link RepoFixture} with `origin.git` and the clone `name` in `base`. The commit holds a `README.md` with `readme`.
 *
 * @param git - The function that runs git in a folder.
 * @param base - The folder that holds `origin.git` and the clone.
 * @param name - The name of the clone folder in `base`.
 * @param readme - The text of `README.md` in the first commit.
 * @returns The fixture with the paths of `origin` and the clone.
 */
export const buildRepo = async (
  git: Git,
  base: string,
  name: string,
  readme: string
) => {
  const origin = path.join(base, "origin.git");
  const dir = path.join(base, name);
  await git(base, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  await git(base, "clone", "--quiet", origin, dir);
  await git(dir, "symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(path.join(dir, "README.md"), readme);
  await git(dir, "add", "README.md");
  await git(dir, "commit", "--quiet", "-m", "initial");
  await git(dir, "push", "--quiet", "-u", "origin", "main");
  await git(dir, "remote", "set-head", "origin", "main");

  const fixture: RepoFixture = {
    dir,
    origin,
    pushBranch: async (branch: string) => {
      await git(dir, "push", "--quiet", "origin", `main:refs/heads/${branch}`);
    },
  };

  return fixture;
};
