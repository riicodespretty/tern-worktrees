import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, spawned } from "@test/harness/tools.ts";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import { checkoutAt, repoRoot } from "@/git/layout/layout.ts";
import {
  gitlinks,
  recordedSubmoduleCommit,
} from "@/git/submodules/gitlinks/gitlinks.ts";
import {
  configValues,
  submodules,
  updateSubmodules,
} from "@/git/submodules/submodules.ts";
import {
  dirtyFiles,
  ignoredEntries,
  newFiles,
  parseStatus,
  parseWorktrees,
  worktrees,
  worktreeStatus,
} from "@/git/worktrees/worktrees.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";

const gitCalls = () => spawned().filter(([program]) => program === "git");

const entry = (fields: Partial<Worktree>) => ({
  branch: null,
  head: "",
  locked: null,
  main: false,
  prunable: false,
  ...fields,
});

const write = (file: string, text = "") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

describe("the layout of a submodule", () => {
  const repo = useRepo("submodule");

  it("gives no main checkout in a submodule folder", async () => {
    const sub = path.join(repo.root, "sub");

    await expect(
      Promise.all([repoRoot(sub), checkoutAt(sub)])
    ).resolves.toStrictEqual([null, null]);
  });

  it("lists a submodule with a moved HEAD as changed, and not one with only a new file", async () => {
    const sub = path.join(repo.root, "sub");
    write(path.join(sub, "new.txt"));

    await expect(dirtyFiles(repo.root)).resolves.toStrictEqual([]);

    await repo.git("-C", sub, "commit", "-q", "--allow-empty", "-m", "moved");

    await expect(dirtyFiles(repo.root)).resolves.toStrictEqual([" M sub"]);
  });

  it("lists the gitlinks and the submodules, and tells which recorded commit a ref holds", async () => {
    const sub = path.join(repo.root, "sub");

    await expect(gitlinks(repo.root)).resolves.toStrictEqual(["sub"]);
    await expect(submodules(repo.root)).resolves.toStrictEqual(["sub"]);

    const head = await repo.git("-C", sub, "rev-parse", "HEAD");
    const recorded = head.trim();

    await expect(
      recordedSubmoduleCommit(repo.root, "HEAD", "sub")
    ).resolves.toBe(recorded);

    await repo.git("-C", sub, "commit", "-q", "--allow-empty", "-m", "lost");
    await repo.git("commit", "-q", "-am", "record lost");
    await repo.git("-C", sub, "reset", "-q", "--hard", "HEAD~1");

    await expect(
      recordedSubmoduleCommit(repo.root, "HEAD", "sub")
    ).resolves.toBeNull();
    await expect(
      recordedSubmoduleCommit(repo.root, "HEAD", "gone")
    ).resolves.toBeNull();
  });

  describe("a non-UTF-8 gitlink", () => {
    beforeEach(() => {
      execFileSync(
        "/bin/sh",
        [
          "-c",
          "git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),$(printf 'x\\377')",
        ],
        { cwd: repo.root }
      );
    });

    it("throws git_failed for a gitlink path that is not UTF-8", async () => {
      await expect(gitlinks(repo.root)).rejects.toStrictEqual(
        new CliError(
          "git_failed",
          "A path name cannot be decoded as UTF-8 without loss"
        )
      );
    });
  });

  it("initializes the submodules of a worktree and repairs the .git files that point nowhere", async () => {
    const wt = path.join(path.dirname(repo.root), "wt");
    await repo.git("worktree", "add", "-q", "-b", "wt", wt);

    await expect(updateSubmodules(repo.root, wt)).resolves.toStrictEqual([]);
    expect(existsSync(path.join(wt, "sub", "lib.txt"))).toBeTruthy();

    const other = path.join(path.dirname(repo.root), "wt2");
    await repo.git("worktree", "add", "-q", "-b", "wt2", other);
    write(path.join(other, "sub", ".git"), "gitdir: ../nowhere\n");
    write(
      path.join(other, "valid", ".git"),
      `gitdir: ${path.join(repo.root, ".git")}\n`
    );
    write(path.join(other, "decoy", ".git"), "gitdir: ../nowhere\n");
    appendFileSync(
      path.join(other, ".gitmodules"),
      '[submodule "valid"]\n\tpath = valid\n[submodule "gone"]\n\tpath = gone\n\turl = decoy\n'
    );

    await expect(updateSubmodules(repo.root, other)).resolves.toStrictEqual([]);
    expect(existsSync(path.join(other, "sub", "lib.txt"))).toBeTruthy();
    expect(
      ["valid", "decoy"].map((dir) => existsSync(path.join(other, dir, ".git")))
    ).toStrictEqual([true, true]);
  });

  it("repairs by a copy of the submodule git folders of the main checkout before the update", async () => {
    const wt = path.join(path.dirname(repo.root), "wt");
    await repo.git("worktree", "add", "-q", "-b", "wt", wt);
    write(path.join(wt, "sub", ".git"), "gitdir: ../nowhere\n");
    failGit((args) => args.includes("update"), "boom");

    await expect(updateSubmodules(repo.root, wt)).resolves.toStrictEqual([
      "submodule update failed: boom",
    ]);

    const copied = path.join(repo.root, ".git", "worktrees", "wt", "modules");

    expect(existsSync(path.join(copied, "sub", "HEAD"))).toBeTruthy();
    expect(existsSync(path.join(wt, "sub", ".git"))).toBeFalsy();
  });

  it("warns for a failed repair before a failed update", async () => {
    const wt = path.join(path.dirname(repo.root), "wt");
    const sub = path.join(path.dirname(repo.root), "sub");
    await repo.git("worktree", "add", "-q", "-b", "wt", wt);
    write(path.join(wt, "sub", ".git"), "gitdir: ../nowhere\n");
    failGit((args) => args.includes("update"), " boom \n");

    await expect(updateSubmodules(sub, wt)).resolves.toStrictEqual([
      `submodule repair failed: ENOENT: no such file or directory, lstat '${path.join(sub, ".git", "modules")}'`,
      "submodule update failed: boom",
    ]);
    expect(existsSync(path.join(wt, "sub", ".git"))).toBeTruthy();
  });
});

describe(updateSubmodules, () => {
  const repo = useRepo("plain");

  it("starts no process without a .gitmodules file", async () => {
    await expect(updateSubmodules(repo.root, repo.root)).resolves.toStrictEqual(
      []
    );
    expect(spawned()).toStrictEqual([]);
  });
});

describe(configValues, () => {
  it("gives the value of each entry", () => {
    expect(
      configValues("submodule.a.path\nlib/a\0submodule.b.path\nb\0")
    ).toStrictEqual(["lib/a", "b"]);
    expect(configValues("")).toStrictEqual([]);
  });
});

describe(parseWorktrees, () => {
  const UUID = "0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c";
  const MAIN = "worktree /git\0HEAD aaa\0branch refs/heads/main\0";
  const ROOT = "/r/.trash/root";

  it.each([
    ["/wt/a", "detached\0locked", [{ locked: "" }]],
    [
      "/wt/b",
      "branch refs/heads/feat/x\0locked why\0prunable gitdir is gone",
      [{ branch: "feat/x", locked: "why", prunable: true }],
    ],
    ["/x/.pool/r", "detached", [{}]],
    ["/wt/.trash/slug", "detached", [{}]],
    [`/wt/${UUID}`, "detached", [{}]],
    [`/wt/.trash/x${UUID}`, "detached", [{}]],
    [`/wt/.trash/${UUID}x`, "detached", [{}]],
    ["/wt/.pool/r", "detached", []],
    [`/wt/.trash/${UUID}`, "detached", []],
  ])("reads the worktree %s with %j", (dir, fields, expected) => {
    const output = `${MAIN}\0worktree ${dir}\0HEAD bbb\0${fields}\0\0`;

    expect(parseWorktrees(output, ROOT, "/wt")).toStrictEqual([
      entry({ branch: "main", head: "aaa", main: true, path: ROOT }),
      ...expected.map((over) => entry({ head: "bbb", path: dir, ...over })),
    ]);
  });

  it("gives a bare main repository no HEAD", () => {
    expect(
      parseWorktrees("worktree /r.git\0bare\0\0", "/r.git", "/wt")
    ).toStrictEqual([entry({ main: true, path: "/r.git" })]);
  });
});

describe(parseStatus, () => {
  it.each([
    ["# branch.oid abc\n# branch.head main\n", "main", 0],
    ["# branch.oid (initial)\n# branch.head new\n? a\n", "new", 1],
    [
      "# branch.head (detached)\n1 .M N... 1 1 1 a b f\n2 R. N... 1 1 1 a b R100 n\to\nu UU x\n? y\n",
      null,
      4,
    ],
    ["? z\n", null, 1],
  ])("reads %j", (output, branch, count) => {
    expect(parseStatus(output)).toStrictEqual({ branch, count });
  });
});

describe("worktree reads", () => {
  const repo = useRepo("plain");

  it("reads what git worktree list prints, without the pool, and fails outside a repository", async () => {
    const base = path.join(path.dirname(repo.root), "wt");
    const add = ["worktree", "add", "-q", "--no-checkout"];
    await repo.git(...add, "-b", "a", path.join(base, "a"));
    await repo.git(...add, "--detach", path.join(base, ".pool", "repo"));
    const listed = await worktrees(repo.root, base);

    expect(
      listed.map((worktree) => [worktree.path, worktree.branch])
    ).toStrictEqual([
      [repo.root, "main"],
      [path.join(base, "a"), "a"],
    ]);
    await expect(
      worktrees(path.dirname(repo.root), base)
    ).rejects.toMatchObject({
      code: "git_failed",
    });
  });

  it("gives the branch and the changes with one git status, and counts without submodules when git fails", async () => {
    write(path.join(repo.root, "new.txt"));
    write(path.join(repo.root, "README.md"), "changed\n");

    await expect(worktreeStatus(repo.root)).resolves.toStrictEqual({
      branch: "main",
      count: 2,
      error: null,
    });
    expect(gitCalls()).toHaveLength(1);

    failGit((args) => args.includes("--ignore-submodules=none"), " broke \n");

    await expect(worktreeStatus(repo.root)).resolves.toStrictEqual({
      branch: "main",
      count: 2,
      error: "broke",
    });

    failGit((args) => args.includes("status"), "all broke");

    await expect(worktreeStatus(repo.root)).resolves.toStrictEqual({
      branch: "main",
      count: 0,
      error: "broke",
    });
  });

  it("lists the changed and untracked files although the config hides untracked files", async () => {
    await repo.git("config", "status.showUntrackedFiles", "no");
    write(path.join(repo.root, "dir", "new.txt"));

    await expect(dirtyFiles(repo.root)).resolves.toStrictEqual([
      "?? dir/new.txt",
    ]);
    await expect(dirtyFiles(path.dirname(repo.root))).rejects.toMatchObject({
      code: "git_failed",
    });
  });

  it("lists the new files with no quotes, without the ignored and tracked ones", async () => {
    await expect(newFiles(repo.root)).resolves.toStrictEqual([]);

    for (const file of [".a b/é", "README.md", "x.log"]) {
      write(path.join(repo.root, file), "x\n");
    }

    await expect(newFiles(repo.root)).resolves.toStrictEqual([".a b/é"]);
    await expect(newFiles(path.dirname(repo.root))).rejects.toMatchObject({
      code: "git_failed",
    });
  });

  describe("ignored files with a fifo", () => {
    beforeEach(() => {
      mkdirSync(path.join(repo.root, "build"), { recursive: true });
      execFileSync("/usr/bin/mkfifo", [path.join(repo.root, "build", "fifo")]);
    });

    it("lists the files of the ignored folders and skips the rebuildable segments", async () => {
      write(
        path.join(repo.root, ".gitignore"),
        "*.log\nbuild/\nnode_modules/\ncache/\n!cache/keep/\n"
      );

      for (const file of [
        "build/a.txt",
        "build/sub/b.txt",
        "build/nested/.git/HEAD",
        "deep/node_modules/y.log",
        "node_modules/z",
        "cache/keep/k",
        "x.log",
        "logs/a.log",
        "logs/b.log",
      ]) {
        write(path.join(repo.root, file));
      }

      symlinkSync("a.txt", path.join(repo.root, "build", "link"));
      const entries = await ignoredEntries(repo.root, ["node_modules"]);

      expect(entries.toSorted()).toStrictEqual([
        "build/a.txt",
        "build/link",
        "build/nested/",
        "build/sub/b.txt",
        "cache/keep/k",
        "logs/a.log",
        "logs/b.log",
        "x.log",
      ]);
      await expect(
        ignoredEntries(repo.root, [
          "build",
          "cache",
          "logs",
          "x.log",
          "node_modules",
        ])
      ).resolves.toStrictEqual([]);
    });
  });

  it.skipIf(process.getuid?.() === 0)(
    "keeps a folder that it cannot read as one entry",
    async () => {
      write(path.join(repo.root, "build", "a.txt"));
      write(path.join(repo.root, ".gitignore"), "build/\n");
      chmodSync(path.join(repo.root, "build"), 0o000);
      onTestFinished(() => {
        chmodSync(path.join(repo.root, "build"), 0o755);
      });

      await expect(ignoredEntries(repo.root, [])).resolves.toStrictEqual([
        "build/",
      ]);
    }
  );
});
