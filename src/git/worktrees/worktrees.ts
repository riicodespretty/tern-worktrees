import { readdirSync } from "node:fs";
import path from "node:path";

import { isUnder } from "@/config/paths/paths.ts";
import { allDone } from "@/core/proc/proc.ts";
import { currentBranch, git, gitAt, lines } from "@/git/git.ts";

/** One entry of `git worktree list`. `locked` holds the text of the lock, empty when the lock has no text, or null when the worktree has no lock. */
export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  main: boolean;
  locked: string | null;
  prunable: boolean;
}

/** Tells if `name` is a random UUID, the form of the folder names in the trash folder of `remove`. */
export const isTrashName = (name: string) =>
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u.test(name);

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
 * Reads the output of `git worktree list --porcelain -z` of the main checkout `root`, main checkout first. The main checkout has the path
 * `root`, because git prints the path of the git folder for a main checkout that keeps it elsewhere. It drops each worktree in the folder
 * `.pool` of the worktree root `wtDir`, and each folder with a random UUID name in its folder `.trash`.
 */
export const parseWorktrees = (output: string, root: string, wtDir: string) =>
  output
    .split("\0\0")
    .filter((record) => record !== "")
    .map((record, index) => parseWorktree(record, index, root))
    .filter(
      ({ main, path: dir }) =>
        main ||
        !(
          isUnder(dir, path.join(wtDir, ".pool")) ||
          (path.dirname(dir) === path.join(wtDir, ".trash") &&
            isTrashName(path.basename(dir)))
        )
    );

/** The worktrees of the repository at `root` ({@link parseWorktrees}), without the pool and trash worktrees of the worktree root `wtDir`. */
export const worktrees = async (root: string, wtDir: string) =>
  parseWorktrees(
    await gitAt(root).must(["worktree", "list", "--porcelain", "-z"]),
    root,
    wtDir
  );

const statusArgs = (dir: string, ignoreSubmodules: "all" | "none") => [
  "-C",
  dir,
  "status",
  "--porcelain=v2",
  "--branch",
  "--untracked-files=all",
  `--ignore-submodules=${ignoreSubmodules}`,
];

/** The branch and the changed-file count of a `git status --porcelain=v2 --branch` output. The branch is null for a detached `HEAD`. */
export const parseStatus = (output: string) => {
  const entries = lines(output);
  const head = entries.find((line) => line.startsWith("# branch.head "));
  const branch = head?.slice("# branch.head ".length);

  return {
    branch: branch === undefined || branch === "(detached)" ? null : branch,
    count: entries.filter((line) => !line.startsWith("# ")).length,
  };
};

/**
 * The `git status --porcelain=v1` lines of the worktree at `dir`. It lists all files that git does not track, even when
 * `status.showUntrackedFiles` hides them. It lists a submodule with changed tracked files or a moved `HEAD`, and not a submodule with only
 * new files.
 */
export const dirtyFiles = async (dir: string) =>
  lines(
    await gitAt(dir).must([
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignore-submodules=untracked",
    ])
  );

/** The path of each file that git does not track and does not ignore in the worktree at `dir`, relative to `dir` and not quoted. */
export const newFiles = async (dir: string) => {
  const output = await gitAt(dir).must([
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ]);

  return output.split("\0").slice(0, -1);
};

/**
 * The branch and the changed-file count of the worktree at `dir` from one `git status`, and `error`, the git error when git cannot count the
 * changes of the submodules. It does not throw. When git fails, for example on a submodule with a broken `.git` file, it counts again without
 * the submodules, and returns count 0 when that fails too.
 */
export const worktreeStatus = async (dir: string) => {
  const full = await git.run(statusArgs(dir, "none"));

  if (full.status === 0) {
    return { ...parseStatus(full.stdout), error: null };
  }

  const error = full.stderr.trim();
  const outer = await git.run(statusArgs(dir, "all"));

  return outer.status === 0
    ? { ...parseStatus(outer.stdout), error }
    : { branch: await currentBranch(dir), count: 0, error };
};

const readFolder = (folder: string) => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return null;
  }
};

/**
 * The files and symbolic links in `folder` (relative to `dir`, ends with `/`) at each depth, relative to `dir`. It follows no symbolic link,
 * and it skips each entry with a name in `skipped`. A nested repository, and a folder that it cannot read, is one entry: the folder.
 */
export const filesIn = (dir: string, folder: string, ...skipped: string[]) => {
  const entries = readFolder(path.join(dir, folder));

  if (entries === null || entries.some((entry) => entry.name === ".git")) {
    return [folder];
  }

  return entries.flatMap((entry) => {
    const relative = `${folder}${entry.name}`;

    if (skipped.includes(entry.name)) {
      return [];
    }

    if (entry.isDirectory()) {
      const nested: string[] = filesIn(dir, `${relative}/`, ...skipped);

      return nested;
    }

    return entry.isFile() || entry.isSymbolicLink() ? [relative] : [];
  });
};

/**
 * The ignored entries of the worktree at `dir`, relative to `dir`: files, symbolic links, and folders that end with `/`. It does not look
 * into submodules, and it skips each path with a segment in `rebuildable`. git prints an ignored folder as one entry, and this lists the
 * files of the folder ({@link filesIn}). `later` is the `rebuildable` list, or a promise of it that git does not wait for.
 */
export const ignoredEntries = async (
  dir: string,
  later: readonly string[] | Promise<readonly string[]>
) => {
  const [output, rebuildable] = await allDone([
    gitAt(dir).must([
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]),
    later,
  ]);

  const entries = output
    .split("\0")
    .filter(
      (entry) =>
        entry !== "" &&
        !entry.split("/").some((segment) => rebuildable.includes(segment))
    );

  const holdsListedEntries = (folder: string) =>
    entries.some((entry) => entry !== folder && entry.startsWith(folder));

  return entries.flatMap((entry) => {
    if (!entry.endsWith("/")) {
      return [entry];
    }

    return holdsListedEntries(entry) ? [] : filesIn(dir, entry, ...rebuildable);
  });
};
