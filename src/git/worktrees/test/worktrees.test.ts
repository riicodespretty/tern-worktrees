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
  prepareRepos,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  changedFileCount,
  dirtyFiles,
  ignoredEntries,
  worktrees,
} from "@/git/worktrees/worktrees.ts";

const AS_ROOT = process.getuid?.() === 0;

const ignoredFixture = async () => {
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
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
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
