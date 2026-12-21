import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import type { Repo } from "@test/harness/repo.ts";
import { spawned } from "@test/harness/tools.ts";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  ownCommitsIn,
  retainedCommits,
  uninitializedFiles,
} from "@/worktree/own-commits/own-commits.ts";
import { filesAt, sameFile } from "@/worktree/own-commits/same-file.ts";

const CHUNK = 64 * 1024;
const LONG = "n".repeat(300);
const big = (last: string) => `${"a".repeat(CHUNK)}${last}`;

const commitRepo = async (
  repo: Repo,
  dir: string,
  links: Record<string, string> = {}
) => {
  await repo.git("init", "-q", dir);
  const entries = Object.entries(links);

  if (entries.length > 0) {
    await repo.git(
      "-C",
      dir,
      "update-index",
      "--add",
      ...entries.flatMap(([at, commit]) => [
        "--cacheinfo",
        `160000,${commit},${at}`,
      ])
    );
  }

  await repo.git("-C", dir, "commit", "-q", "--allow-empty", "-m", "c");
  const head = await repo.git("-C", dir, "rev-parse", "HEAD");

  return head.trim();
};

describe("files of a worktree", () => {
  const repo = useRepo("plain");
  const at = (name: string) => path.join(repo.home, name);

  it.each([
    ["two files with the same bytes over two chunks", big("b"), big("b"), true],
    ["a difference in the second chunk", big("b"), big("c"), false],
    ["files of different sizes", "ab", "abc", false],
    ["a missing file", "ab", null, false],
    ["a folder", "ab", "/", false],
    ["an empty file and a file that is not empty", "", "x", false],
  ])("compares %s", (_name, left, right, same) => {
    writeFileSync(at("left"), left);

    if (right === "/") {
      mkdirSync(at("right"));
    } else if (right !== null) {
      writeFileSync(at("right"), right);
    }

    expect(sameFile(at("left"), at("right"))).toBe(same);
  });

  it("closes each file that it compares", () => {
    writeFileSync(at("left"), "ab");
    writeFileSync(at("right"), "ab");
    const open = readdirSync("/dev/fd").length;

    expect([
      sameFile(at("left"), at("right")),
      readdirSync("/dev/fd").length,
    ]).toStrictEqual([true, open]);
  });

  it("lists a file, each file of a folder, none for a missing path or a path under a file, and the folder itself when it cannot read it", () => {
    mkdirSync(at("dir/deep/shut"), { recursive: true });
    writeFileSync(at("dir/one"), "1");
    writeFileSync(at("dir/deep/two"), "2");
    chmodSync(at("dir/deep/shut"), 0o000);
    onTestFinished(() => {
      chmodSync(at("dir/deep/shut"), 0o755);
    });

    const listed = [
      "dir/one",
      "dir/deep",
      "missing",
      "dir/one/below",
      "dir/deep/shut",
      LONG,
    ].map((relative) => filesAt(repo.home, relative).toSorted());

    expect(listed).toStrictEqual([
      ["dir/one"],
      ["dir/deep/shut/", "dir/deep/two"],
      [],
      [],
      ["dir/deep/shut/"],
      [`${LONG}/`],
    ]);
  });

  it("lists the files of a submodule folder that a submodule records but nobody initialized", async () => {
    const head = await repo.git("rev-parse", "HEAD");
    await repo.git(
      "-C",
      repo.root,
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${head.trim()},inner`
    );
    mkdirSync(path.join(repo.root, "inner/nested"), { recursive: true });
    writeFileSync(path.join(repo.root, "inner/nested/file"), "x");
    const name = path.basename(repo.root);

    await expect(
      uninitializedFiles(path.dirname(repo.root), [name], [])
    ).resolves.toStrictEqual([`${name}/inner/nested/file`]);
  });

  it("records no commit for a submodule that the main checkout does not record, nor for the submodules under it", async () => {
    mkdirSync(path.join(repo.root, "x/y"), { recursive: true });
    const retained = retainedCommits(["x", "x/y"], repo.root);

    await expect(
      Promise.all([retained.get("x"), retained.get("x/y")])
    ).resolves.toStrictEqual([null, null]);
    expect(
      spawned().filter((call) => call[0] === "git" && call.includes("ls-tree"))
    ).toHaveLength(1);
  });

  it("records for each submodule the commit that its first initialized parent records, or HEAD of the main checkout for a top one", async () => {
    const lib = path.join(repo.root, "lib");
    const deep = await commitRepo(repo, path.join(lib, "vendor/deep"));
    const extra = await commitRepo(repo, path.join(lib, "pkgs/extra"));
    const vendor = await commitRepo(repo, path.join(lib, "vendor"), { deep });

    const top = await commitRepo(repo, lib, {
      "pkgs/extra": extra,
      vendor,
    });

    await repo.git("update-index", "--add", "--cacheinfo", `160000,${top},lib`);
    await repo.git("commit", "-q", "-m", "lib");
    const subs = ["lib", "lib/vendor", "lib/vendor/deep", "lib/pkgs/extra"];
    const retained = retainedCommits(subs, repo.root);

    await expect(
      Promise.all(subs.map(async (sub) => await retained.get(sub)))
    ).resolves.toStrictEqual([top, vendor, deep, extra]);
  });
});

describe("own commits of a checkout", () => {
  const repo = useRepo("origin");

  it("fetches with --prune, and counts a commit of a deleted remote branch and a stash entry that the main checkout lacks", async () => {
    const short = async (rev: string) => {
      const hash = await repo.git("rev-parse", "--short", rev);

      return hash.trim();
    };

    await repo.git("switch", "-q", "-c", "feat");
    await repo.git("commit", "-q", "--allow-empty", "-m", "own");
    await repo.git("push", "-q", "origin", "feat");
    await repo.git("switch", "-q", "main");
    const origin = path.join(path.dirname(repo.root), "origin.git");
    await repo.git("-C", origin, "branch", "-q", "-D", "feat");
    writeFileSync(path.join(repo.root, "README.md"), "changed\n");
    await repo.git("stash", "-q");
    const main = path.join(repo.home, "main");
    await commitRepo(repo, main);

    await expect(ownCommitsIn(repo.root, main)).resolves.toStrictEqual({
      entries: [
        `unpushed ${await short("feat")}`,
        `stash ${await short("stash@{0}")}`,
      ],
      fetchWarning: null,
    });
  });
});
