import { gitMustWith, gitMust, gitSucceeds, lines } from "@/git/git.ts";

/**
 * Tells if the object store of the repository at `dir` holds `commit`.
 *
 * @param dir - The directory of the repository.
 * @param commit - The commit to look for.
 * @returns True when the object store holds `commit`.
 */
const hasCommit = async (dir: string, commit: string): Promise<boolean> =>
  await gitSucceeds(dir, "cat-file", "-e", `${commit}^{commit}`);

/**
 * The short hashes of the commits of `HEAD` and of the local branches of the repository at `dir` that no remote branch holds and no commit of
 * `retained` holds. It skips each commit of `retained` that the repository does not hold.
 *
 * @param dir - The directory of the repository.
 * @param retained - The commits that count as kept.
 * @returns The short hashes of the commits that no remote branch holds.
 */
export const unpushedCommits = async (
  dir: string,
  retained: readonly string[]
): Promise<string[]> => {
  const held = await Promise.all(
    retained.map(async (commit) =>
      (await hasCommit(dir, commit)) ? [commit] : []
    )
  );

  return lines(
    await gitMust(
      dir,
      "rev-list",
      "--abbrev-commit",
      "HEAD",
      "--branches",
      "--not",
      "--remotes",
      ...held.flat()
    )
  );
};

/** A commit as its full hash and its short hash. */
export interface CommitId {
  hash: string;
  short: string;
}

/**
 * The commits of `output`, one `<hash> <short hash>` line each.
 *
 * @param output - The git output with one `<hash> <short hash>` line for each commit.
 * @returns The full hash and short hash of each commit.
 */
const commitIds = (output: string): CommitId[] =>
  lines(output).map((line) => {
    const [hash, short] = line.split(" ");

    return { hash, short };
  });

/**
 * The commit of each remote-tracking ref of the repository at `dir`.
 *
 * @param dir - The directory of the repository.
 * @returns The commit hashes of the remote-tracking refs.
 */
export const remoteTips = async (dir: string): Promise<string[]> =>
  lines(
    await gitMust(
      dir,
      "for-each-ref",
      "--format=%(objectname)",
      "refs/remotes/"
    )
  );

/**
 * Each commit of `HEAD`, of the local branches, of the tags and of `tips` in the repository at `dir` that no remote branch holds. git reads `tips` on its
 * standard input, so the length of the list does not change the command line.
 *
 * @param dir - The directory of the repository.
 * @param tips - The commits that git reads on its standard input.
 * @returns The commits that no remote branch holds.
 */
export const commitsOffRemotes = async (
  dir: string,
  tips: readonly string[]
): Promise<CommitId[]> =>
  commitIds(
    await gitMustWith(
      { input: tips.map((tip) => `${tip}\n`).join("") },
      dir,
      "rev-list",
      "--stdin",
      "--no-commit-header",
      "--format=%H %h",
      "HEAD",
      "--branches",
      "--tags",
      "--not",
      "--remotes"
    )
  );

/**
 * The commit of each stash entry of the repository at `dir`, newest first.
 *
 * @param dir - The directory of the repository.
 * @returns The commits of the stash entries, newest first.
 */
export const stashCommits = async (dir: string): Promise<CommitId[]> =>
  commitIds(await gitMust(dir, "stash", "list", "--format=%H %h"));

/**
 * The full hashes of `commits` that the repository at `dir` holds. It holds a commit when its object store has the commit, also with no ref
 * on it, unless only the remote-tracking refs of the ovnfs remotes (`refs/remotes/ovnfs/*`) hold it: `ovnfs rm` removes those refs. git reads
 * `commits` on its standard input, so the length of the list does not change the command line.
 *
 * @param dir - The directory of the repository.
 * @param commits - The commit hashes to check.
 * @returns The full hashes of the commits that the repository holds.
 */
export const heldCommits = async (
  dir: string,
  commits: readonly string[]
): Promise<Set<string>> => {
  if (commits.length === 0) {
    return new Set();
  }

  const [present, onlyOvnfs] = await Promise.all([
    gitMustWith(
      { input: commits.map((commit) => `${commit}\n`).join("") },
      dir,
      "cat-file",
      "--batch-check=%(objectname) %(objecttype)"
    ),
    gitMust(
      dir,
      "rev-list",
      "--glob=refs/remotes/ovnfs",
      "--not",
      "--exclude=refs/remotes/ovnfs/*",
      "--all"
    ),
  ]);

  const leaving = new Set(lines(onlyOvnfs));

  const found = lines(present)
    .map((line) => line.split(" "))
    .filter(([, type]) => type === "commit")
    .map(([name]) => name);

  return new Set(found.filter((commit) => !leaving.has(commit)));
};
