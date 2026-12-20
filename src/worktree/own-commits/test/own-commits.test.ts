import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  retainedCommits,
  uninitializedFiles,
} from "@/worktree/own-commits/own-commits.ts";
import { filesAt, sameFile } from "@/worktree/own-commits/same-file.ts";

const CHUNK = 64 * 1024;
const LONG = "n".repeat(300);
const big = (last: string) => `${"a".repeat(CHUNK)}${last}`;

describe("files of a worktree", () => {
  const repo = useRepo("plain");
  const at = (name: string) => path.join(repo.home, name);

  it.each([
    ["two files with the same bytes over two chunks", big("b"), big("b"), true],
    ["a difference in the second chunk", big("b"), big("c"), false],
    ["files of different sizes", "ab", "abc", false],
    ["a missing file", "ab", null, false],
    ["a folder", "ab", "/", false],
  ])("compares %s", (_name, left, right, same) => {
    writeFileSync(at("left"), left);

    if (right === "/") {
      mkdirSync(at("right"));
    } else if (right !== null) {
      writeFileSync(at("right"), right);
    }

    expect(sameFile(at("left"), at("right"))).toBe(same);
  });

  it("lists a file, each file of a folder, none for a missing path or a path under a file, and the folder itself when it cannot read it", () => {
    mkdirSync(at("dir/deep/shut"), { recursive: true });
    writeFileSync(at("dir/one"), "1");
    writeFileSync(at("dir/deep/two"), "2");
    chmodSync(at("dir/deep/shut"), 0o000);

    const listed = [
      "dir/one",
      "dir/deep",
      "missing",
      "dir/one/below",
      "dir/deep/shut",
      LONG,
    ].map((relative) => filesAt(repo.home, relative).toSorted());

    chmodSync(at("dir/deep/shut"), 0o755);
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
  });
});
