import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  git,
  gitShim,
  ignoreGlobally,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  changedFileCount,
  commitIfAny,
  dirtyFiles,
  fetchOrigin,
  gitMust,
  gitRun,
  gitSucceeds,
  ignoredEntries,
  isAncestor,
  worktrees,
} from "@/git/git.ts";

/** True when the tests run as root, who can read a folder with mode `000`. */
const AS_ROOT = process.getuid?.() === 0;

const trackingRefs = async (dir: string): Promise<string> =>
  await git(
    dir,
    "for-each-ref",
    "--format=%(refname)",
    "refs/remotes/origin/gone"
  );

/**
 * A repository with ignored files: an ignored folder `a` with a nested repository, a symbolic link and a FIFO in it, ignored folders that hold
 * only `node_modules` files, a folder that is not ignored with one ignored file (`notes`) or only ignored files (`only`), an ignored nested
 * repository, a nested repository that is not ignored, an empty ignored folder, and an ignored folder with a tracked file (`kept`).
 *
 * @returns The directory of the repository with the ignored files.
 */
const ignoredFixture = async (): Promise<string> => {
  await ignoreGlobally(
    ".env",
    "a/",
    "node_modules",
    "vendor-repo/",
    "empty/",
    "kept/",
    "*.fifo"
  );
  const { dir } = await tmpRepo();

  const files = [
    ".env",
    "a/.env",
    "a/deep/key.pem",
    "a/r/file",
    "a/node_modules/x/.env",
    "node_modules/x/.env",
    "notes/todo.txt",
    "notes/.env",
    "only/.env",
    "only/node_modules/y.js",
    "vendor-repo/file",
    "plain-repo/.env",
    "kept/tracked.txt",
    "kept/local.txt",
  ];

  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), "x\n");
  }

  symlinkSync("missing", path.join(dir, "a", "link"));
  execFileSync("/usr/bin/mkfifo", [path.join(dir, "a", "p.fifo")]);
  mkdirSync(path.join(dir, "empty"));
  await Promise.all(
    ["a/r", "vendor-repo", "plain-repo"].map(
      async (repo) => await git(path.join(dir, repo), "init", "--quiet")
    )
  );
  await git(dir, "add", "-f", "kept/tracked.txt");
  await git(dir, "commit", "--quiet", "-m", "kept");

  return dir;
};

/** The ignored files of {@link ignoredFixture} that are not in `node_modules`, with a nested repository as one entry. */
const PRUNED = [
  ".env",
  "a/.env",
  "a/deep/key.pem",
  "a/link",
  "a/r/",
  "kept/local.txt",
  "notes/.env",
  "only/.env",
  "vendor-repo/",
];

describe("git helpers", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(gitRun, () => {
    it("runs git in the directory and gives its status and output", async () => {
      const repo = await tmpRepo();
      await expect(
        gitRun(repo.dir, "branch", "--show-current")
      ).resolves.toStrictEqual({ status: 0, stderr: "", stdout: "main\n" });
      await expect(
        gitRun(tempDir("plain"), "rev-parse", "--git-dir")
      ).resolves.toMatchObject({ status: 128 });
    });
  });

  describe(gitMust, () => {
    it("gives the output of git and raises git_failed when git fails", async () => {
      const repo = await tmpRepo();
      await expect(gitMust(repo.dir, "branch", "--show-current")).resolves.toBe(
        "main\n"
      );
      await expect(
        gitMust(tempDir("plain"), "rev-parse", "--git-dir")
      ).rejects.toMatchObject({ code: "git_failed" });
    });
  });

  describe(gitSucceeds, () => {
    it("tells if git exits with status 0", async () => {
      const repo = await tmpRepo();
      await expect(
        gitSucceeds(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/main"
        )
      ).resolves.toBeTruthy();
      await expect(
        gitSucceeds(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/missing"
        )
      ).resolves.toBeFalsy();
    });
  });

  describe(isAncestor, () => {
    it("tells if a commit is an ancestor of another commit", async () => {
      const repo = await tmpRepo();
      await git(repo.dir, "switch", "--quiet", "-c", "work");
      await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "work");
      await expect(isAncestor(repo.dir, "main", "work")).resolves.toBeTruthy();
      await expect(isAncestor(repo.dir, "work", "main")).resolves.toBeFalsy();
    });
  });

  describe(fetchOrigin, () => {
    it("fetches, and prunes the deleted branches of origin only when asked", async () => {
      const repo = await tmpRepo();
      await repo.pushBranch("gone");
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(repo.origin, "branch", "--quiet", "-D", "gone");
      await expect(fetchOrigin(repo.dir, false)).resolves.toBeNull();
      await expect(trackingRefs(repo.dir)).resolves.toBe(
        "refs/remotes/origin/gone\n"
      );
      await expect(fetchOrigin(repo.dir, true)).resolves.toBeNull();
      await expect(trackingRefs(repo.dir)).resolves.toBe("");
    });

    it.each([true, false])(
      "gives a warning when the fetch fails with prune %j",
      async (prune) => {
        const repo = await tmpRepo();
        await git(
          repo.dir,
          "remote",
          "set-url",
          "origin",
          path.join(tempDir("missing"), "nope.git")
        );
        await expect(fetchOrigin(repo.dir, prune)).resolves.toMatch(
          /^fetch failed: .+/u
        );
      }
    );
  });

  describe(worktrees, () => {
    it("lists the main checkout, a linked and a locked worktree", async () => {
      const repo = await tmpRepo();
      const base = tempDir("wt");
      const headLine = await git(repo.dir, "rev-parse", "HEAD");
      const head = headLine.trim();
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "feature/x",
        path.join(base, "a-linked")
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        path.join(base, "b-locked")
      );
      await git(repo.dir, "worktree", "lock", path.join(base, "b-locked"));
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "kept",
        path.join(base, "c kept")
      );
      await git(
        repo.dir,
        "worktree",
        "lock",
        "--reason",
        "kept for review",
        path.join(base, "c kept")
      );
      await expect(worktrees(repo.dir)).resolves.toStrictEqual([
        {
          head,
          branch: "main",
          locked: null,
          main: true,
          path: repo.dir,
          prunable: false,
        },
        {
          head,
          branch: "feature/x",
          locked: null,
          main: false,
          path: path.join(base, "a-linked"),
          prunable: false,
        },
        {
          head,
          branch: null,
          locked: "",
          main: false,
          path: path.join(base, "b-locked"),
          prunable: false,
        },
        {
          head,
          branch: "kept",
          locked: "kept for review",
          main: false,
          path: path.join(base, "c kept"),
          prunable: false,
        },
      ]);
    });

    it("lists a bare repository without a HEAD", async () => {
      const repo = await tmpRepo();
      await expect(worktrees(repo.origin)).resolves.toStrictEqual([
        {
          branch: null,
          head: "",
          locked: null,
          main: true,
          path: repo.origin,
          prunable: false,
        },
      ]);
    });

    it("marks a worktree whose dir is gone as prunable", async () => {
      const repo = await tmpRepo();
      const linked = path.join(tempDir("wt"), "linked");
      await git(repo.dir, "worktree", "add", "--quiet", "-b", "side", linked);
      rmSync(linked, { force: true, recursive: true });
      const list = await worktrees(repo.dir);
      expect(
        list.map((worktree) => [worktree.branch, worktree.prunable])
      ).toStrictEqual([
        ["main", false],
        ["side", true],
      ]);
    });

    it("raises git_failed outside a repo", async () => {
      await expect(worktrees(tempDir("plain"))).rejects.toMatchObject({
        code: "git_failed",
      });
    });
  });

  describe(dirtyFiles, () => {
    it("lists changed and untracked files", async () => {
      const repo = await tmpRepo();
      await expect(dirtyFiles(repo.dir)).resolves.toStrictEqual([]);
      writeFileSync(path.join(repo.dir, "README.md"), "changed\n");
      writeFileSync(path.join(repo.dir, "new.txt"), "new\n");
      await expect(dirtyFiles(repo.dir)).resolves.toStrictEqual([
        " M README.md",
        "?? new.txt",
      ]);
    });

    it("lists untracked files when status.showUntrackedFiles is no", async () => {
      const repo = await tmpRepo();
      await git(repo.dir, "config", "status.showUntrackedFiles", "no");
      mkdirSync(path.join(repo.dir, "notes"));
      writeFileSync(path.join(repo.dir, "notes", "draft.txt"), "x\n");
      await expect(dirtyFiles(repo.dir)).resolves.toStrictEqual([
        "?? notes/draft.txt",
      ]);
    });

    it("raises git_failed outside a repo", async () => {
      await expect(dirtyFiles(tempDir("plain"))).rejects.toMatchObject({
        code: "git_failed",
      });
    });
  });

  describe(changedFileCount, () => {
    it("counts the changed and untracked files with no error", async () => {
      const repo = await tmpRepo();
      writeFileSync(path.join(repo.dir, "README.md"), "changed\n");
      writeFileSync(path.join(repo.dir, "new.txt"), "new\n");
      await expect(changedFileCount(repo.dir)).resolves.toStrictEqual({
        count: 2,
        error: null,
      });
    });

    it("gives 0 and the git error outside a repo", async () => {
      await expect(changedFileCount(tempDir("plain"))).resolves.toStrictEqual({
        count: 0,
        error:
          "fatal: not a git repository (or any of the parent directories): .git",
      });
    });

    it("gives 0 when the count without the submodules fails too, also after git printed lines", async () => {
      const repo = await tmpRepo();
      await gitShim(
        `case " $* " in *" --ignore-submodules=none "*) echo 'status broke' >&2; exit 1;; *" --ignore-submodules=all "*) echo '?? partial'; exit 1;; esac`
      );
      await expect(changedFileCount(repo.dir)).resolves.toStrictEqual({
        count: 0,
        error: "status broke",
      });
    });
  });

  describe(ignoredEntries, () => {
    it("gives the ignored files that git lists one by one", async () => {
      const dir = await ignoredFixture();

      const output = await git(
        dir,
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard"
      );

      const files = await ignoredEntries(dir, []);
      expect(files.toSorted()).toStrictEqual(
        output
          .split("\0")
          .filter((file) => file !== "")
          .toSorted()
      );
    });

    it("does not look into a folder with a rebuildable segment, and gives each file once", async () => {
      const dir = await ignoredFixture();
      const files = await ignoredEntries(dir, ["node_modules"]);
      expect(files.toSorted()).toStrictEqual(PRUNED);
    });

    it("leaves out a file that git lists itself when a segment of its path is rebuildable, and a file of that name in an ignored folder", async () => {
      await ignoreGlobally("*.log", "a/");
      const { dir } = await tmpRepo();

      for (const file of [
        "dist/x.log",
        "a/dist/y.log",
        "a/keep.log",
        "top.log",
      ]) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), "x\n");
      }

      const files = await ignoredEntries(dir, ["dist", "top.log"]);
      expect(files.toSorted()).toStrictEqual(["a/keep.log"]);
    });

    it.skipIf(AS_ROOT)(
      "gives a folder that it cannot read as one entry",
      async () => {
        const dir = await ignoredFixture();
        const locked = path.join(dir, "a", "locked");
        mkdirSync(locked);
        writeFileSync(path.join(locked, ".env"), "x\n");
        chmodSync(locked, 0o000);

        try {
          const files = await ignoredEntries(dir, ["node_modules"]);
          expect(files.toSorted()).toStrictEqual(
            [...PRUNED, "a/locked/"].toSorted()
          );
        } finally {
          chmodSync(locked, 0o755);
        }
      }
    );
  });
});

describe("git reads of commits", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(commitIfAny, () => {
    it("gives the commit of a ref, and null for a ref that names no commit", async () => {
      const repo = await tmpRepo();
      const head = await git(repo.dir, "rev-parse", "HEAD");
      await expect(
        Promise.all([
          commitIfAny(repo.dir, "refs/heads/main"),
          commitIfAny(repo.dir, "refs/heads/none"),
        ])
      ).resolves.toStrictEqual([head.trim(), null]);
    });
  });
});
