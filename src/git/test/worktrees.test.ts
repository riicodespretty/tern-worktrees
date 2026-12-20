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
import { describe, expect, it } from "vite-plus/test";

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
  parseStatus,
  parseWorktrees,
  worktrees,
  worktreeStatus,
} from "@/git/worktrees/worktrees.ts";

const gitCalls = () => spawned().filter(([program]) => program === "git");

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

  it("throws git_failed for a gitlink path that is not UTF-8", async () => {
    execFileSync(
      "/bin/sh",
      [
        "-c",
        "git update-index --add --cacheinfo 160000,$(git rev-parse HEAD),$(printf 'x\\377')",
      ],
      { cwd: repo.root }
    );
    await expect(gitlinks(repo.root)).rejects.toStrictEqual(
      new CliError(
        "git_failed",
        "A path name cannot be decoded as UTF-8 without loss"
      )
    );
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
    appendFileSync(
      path.join(other, ".gitmodules"),
      '[submodule "valid"]\n\tpath = valid\n[submodule "gone"]\n\tpath = gone\n'
    );
    await expect(updateSubmodules(repo.root, other)).resolves.toStrictEqual([]);
    expect(existsSync(path.join(other, "sub", "lib.txt"))).toBeTruthy();
    expect(existsSync(path.join(other, "valid", ".git"))).toBeTruthy();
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

  it("starts no git submodule process when create makes a worktree", async () => {
    const run = await repo.cli(
      "create",
      "--repo",
      repo.root,
      "--branch",
      "b",
      "--new",
      "--no-tab"
    );

    expect(run.code).toBe(0);
    expect(
      spawned().filter((call) => call.includes("submodule"))
    ).toStrictEqual([]);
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
  it("reads each field, keeps the main checkout at root and drops pool worktrees and trash folders with a UUID name", () => {
    const records = [
      "worktree /git\0HEAD aaa\0branch refs/heads/main\0",
      "worktree /wt/a\0HEAD bbb\0detached\0locked\0",
      "worktree /wt/b\0HEAD ccc\0branch refs/heads/feat/x\0locked why\0prunable gitdir file points to non-existent location\0",
      "worktree /wt/.pool/r\0HEAD ddd\0detached\0",
      "worktree /wt/.trash/0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c\0HEAD eee\0detached\0",
      "worktree /x/.pool/r\0HEAD fff\0detached\0",
      "worktree /wt/.trash/slug\0HEAD ggg\0detached\0",
      "worktree /wt/0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c\0HEAD hhh\0detached\0",
      "worktree /wt/.trash/x0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c\0HEAD iii\0detached\0",
      "worktree /wt/.trash/0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2cx\0HEAD jjj\0detached\0",
      "",
    ];

    expect(
      parseWorktrees(records.join("\0"), "/r/.trash/root", "/wt")
    ).toStrictEqual([
      {
        branch: "main",
        head: "aaa",
        locked: null,
        main: true,
        path: "/r/.trash/root",
        prunable: false,
      },
      {
        branch: null,
        head: "bbb",
        locked: "",
        main: false,
        path: "/wt/a",
        prunable: false,
      },
      {
        branch: "feat/x",
        head: "ccc",
        locked: "why",
        main: false,
        path: "/wt/b",
        prunable: true,
      },
      {
        branch: null,
        head: "fff",
        locked: null,
        main: false,
        path: "/x/.pool/r",
        prunable: false,
      },
      {
        branch: null,
        head: "ggg",
        locked: null,
        main: false,
        path: "/wt/.trash/slug",
        prunable: false,
      },
      {
        branch: null,
        head: "hhh",
        locked: null,
        main: false,
        path: "/wt/0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c",
        prunable: false,
      },
      {
        branch: null,
        head: "iii",
        locked: null,
        main: false,
        path: "/wt/.trash/x0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c",
        prunable: false,
      },
      {
        branch: null,
        head: "jjj",
        locked: null,
        main: false,
        path: "/wt/.trash/0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2cx",
        prunable: false,
      },
    ]);
  });

  it("gives a bare main repository no HEAD", () => {
    expect(
      parseWorktrees("worktree /r.git\0bare\0\0", "/r.git", "/wt")
    ).toStrictEqual([
      {
        branch: null,
        head: "",
        locked: null,
        main: true,
        path: "/r.git",
        prunable: false,
      },
    ]);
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

  it("lists the worktrees without the pool and trash folders, keeps those of a repository named .trash, and fails outside a repository", async () => {
    const base = path.join(path.dirname(repo.root), "wt");
    await repo.git("worktree", "add", "-q", "-b", "a", path.join(base, "a"));
    await repo.git(
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(base, ".pool", "repo")
    );
    await repo.git(
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(base, ".trash", "0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c")
    );
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "s",
      path.join(base, ".trash", "s")
    );
    const listed = await worktrees(repo.root, base);
    expect(
      listed
        .map((worktree) => [worktree.path, worktree.branch])
        .toSorted(([a], [b]) => String(a).localeCompare(String(b)))
    ).toStrictEqual([
      [repo.root, "main"],
      [path.join(base, ".trash", "s"), "s"],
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
    execFileSync("/usr/bin/mkfifo", [path.join(repo.root, "build", "fifo")]);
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

  it.skipIf(process.getuid?.() === 0)(
    "keeps a folder that it cannot read as one entry",
    async () => {
      write(path.join(repo.root, "build", "a.txt"));
      write(path.join(repo.root, ".gitignore"), "build/\n");
      chmodSync(path.join(repo.root, "build"), 0o000);
      const entries = await ignoredEntries(repo.root, []);
      chmodSync(path.join(repo.root, "build"), 0o755);
      expect(entries).toStrictEqual(["build/"]);
    }
  );
});
