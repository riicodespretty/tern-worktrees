import { filesIn, hasSegmentIn } from "@/git/folder-files.ts";
import { gitMust, gitRun, lines } from "@/git/git.ts";

/** One entry of `git worktree list`. `locked` holds the text of the lock, empty when the lock has no text, or null when the worktree has no lock. */
export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  main: boolean;
  locked: string | null;
  prunable: boolean;
}

const parseWorktree = (record: string, index: number, root: string) => {
  const [first, ...fields] = record.split("\0");
  const main = index === 0;

  const worktree: Worktree = {
    main,
    branch: null,
    head: "",
    locked: null,
    path: main ? root : first.slice("worktree ".length),
    prunable: false,
  };

  for (const field of fields) {
    const [key] = field.split(" ");
    const value = field.slice(key.length + 1);

    if (key === "HEAD") {
      worktree.head = value;
    } else if (key === "branch") {
      worktree.branch = value.slice("refs/heads/".length);
    } else if (key === "locked") {
      worktree.locked = value;
    } else if (key === "prunable") {
      worktree.prunable = true;
    }
  }

  return worktree;
};

/**
 * All worktrees of the repository at `root`, with the main checkout first. The entry of the main checkout always has the path `root`, because
 * git gives the path of the git folder for a main checkout that keeps its git folder elsewhere.
 *
 * @param root - The path of the main checkout.
 * @returns The worktrees, with the main checkout first.
 */
export const worktrees = async (root: string) => {
  const output = await gitMust(root, "worktree", "list", "--porcelain", "-z");

  return output
    .split("\0\0")
    .filter((record) => record !== "")
    .map((record, index) => parseWorktree(record, index, root));
};

const statusArgs = (ignoreSubmodules: "all" | "none") => [
  "status",
  "--porcelain",
  "--untracked-files=all",
  `--ignore-submodules=${ignoreSubmodules}`,
];

/**
 * The `git status --porcelain` lines of the worktree at `dir`, submodule changes included. It lists each file that git does not track,
 * also when `status.showUntrackedFiles` hides them.
 *
 * @param dir - The directory of the worktree.
 * @returns The `git status --porcelain` lines.
 */
export const dirtyFiles = async (dir: string) =>
  lines(await gitMust(dir, ...statusArgs("none")));

/** The number of changed files of the worktree at `dir`, and `error`, the git error when git cannot count them, else null. */
export interface ChangedCount {
  count: number;
  error: string | null;
}

/**
 * Counts the files that {@link dirtyFiles} lists, without a throw. When git fails, for example on a submodule with a broken `.git` file,
 * `error` holds the git error and the count does not include the submodules. The count is 0 when that fails too.
 *
 * @param dir - The directory of the worktree.
 * @returns The count of changed files and the git error, or null.
 */
export const changedFileCount = async (dir: string) => {
  const full = await gitRun(dir, ...statusArgs("none"));

  if (full.status === 0) {
    return { count: lines(full.stdout).length, error: null };
  }

  const outer = await gitRun(dir, ...statusArgs("all"));

  return {
    count: outer.status === 0 ? lines(outer.stdout).length : 0,
    error: full.stderr.trim(),
  };
};

/**
 * The ignored entries of the worktree at `dir`, as paths relative to `dir`: files, symbolic links, and folders that end with `/`. It does not
 * look into submodules, and it skips each path with a segment in `rebuildable`. git gives an ignored folder as one entry without opening
 * it, and this lists the files of the folder ({@link filesIn}). A nested repository, and a folder that it cannot read, stay one folder entry.
 *
 * @param dir - The directory of the worktree.
 * @param rebuildable - The path segments to skip.
 * @returns The ignored entries, relative to `dir`.
 */
export const ignoredEntries = async (
  dir: string,
  rebuildable: readonly string[]
) => {
  const output = await gitMust(
    dir,
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory"
  );

  const entries = output
    .split("\0")
    .filter((entry) => entry !== "" && !hasSegmentIn(entry, rebuildable));

  const holdsListedEntries = (folder: string) =>
    entries.some((entry) => entry !== folder && entry.startsWith(folder));

  return entries.flatMap((entry) => {
    if (!entry.endsWith("/")) {
      return [entry];
    }

    return holdsListedEntries(entry) ? [] : filesIn(dir, entry, ...rebuildable);
  });
};
