import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  ALLOW_FILE_PROTOCOL,
  git,
  logGitCalls,
  nestedSubmodules,
  readLog,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { rejection } from "@/core/test/proc.test-utils.ts";
import { linkedWorktree } from "@/worktree/test/work-to-lose-submodules.test-utils.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

describe("work to lose with submodules", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe("commits that the main checkout records", () => {
    it("retains nested release history recorded in the main checkout without fetched tags", async () => {
      const dir = await nestedSubmodules();
      const outer = path.join(dir, "outer");
      const inner = path.join(outer, "inner");
      await git(
        inner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "release one"
      );
      await git(inner, "tag", "v1");
      await git(
        inner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "release two"
      );
      await git(inner, "tag", "v2");
      await git(outer, "commit", "--quiet", "-am", "pin inner release");
      await git(dir, "commit", "--quiet", "-am", "pin outer release");
      await git(inner, "tag", "-d", "v1", "v2");
      await expect(
        guardWorkToLose(dir, "recreating", dir, [])
      ).resolves.toStrictEqual([]);
      await expect(
        guardWorkToLose(dir, { removing: "linked" }, dir, [])
      ).resolves.toStrictEqual([]);
    });

    it("uses the recorded outer commit also when the submodule folder of the main checkout has moved on", async () => {
      const dir = await nestedSubmodules();
      const outer = path.join(dir, "outer");
      const inner = path.join(outer, "inner");
      const checkout = await linkedWorktree(dir, "--detach");
      await git(
        inner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private release"
      );
      const commit = await git(inner, "rev-parse", "--short", "HEAD");
      await git(outer, "commit", "--quiet", "-am", "pin private release");
      await git(
        path.join(checkout, "outer"),
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        outer,
        "HEAD"
      );
      await git(
        path.join(checkout, "outer", "inner"),
        "fetch",
        "--quiet",
        "--no-tags",
        inner,
        "HEAD"
      );
      await git(
        path.join(checkout, "outer", "inner"),
        "checkout",
        "--quiet",
        "FETCH_HEAD"
      );
      await git(
        path.join(checkout, "outer"),
        "commit",
        "--quiet",
        "-am",
        "pin private inner"
      );
      await git(checkout, "commit", "--quiet", "-am", "pin private outer");

      const error = await rejection(
        guardWorkToLose(checkout, "recreating", dir, [])
      );

      expect(error.extra.files).toContain(
        `outer/inner: unpushed ${commit.trim()}`
      );
    });

    it("checks submodules below ordinary directories", async () => {
      const dir = await nestedSubmodules();
      await git(dir, "mv", "outer", "nested-outer");
      await git(dir, "commit", "--quiet", "-am", "move submodule");
      mkdirSync(path.join(dir, "vendor"));
      await git(dir, "mv", "nested-outer", "vendor/outer");
      await git(
        path.join(dir, "vendor", "outer"),
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private release"
      );
      await git(dir, "commit", "--quiet", "-am", "nest submodule");
      await expect(
        guardWorkToLose(dir, "recreating", dir, [])
      ).resolves.toStrictEqual([]);
    });

    it("allows a clean linked worktree with pushed submodules when main has an unborn HEAD", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "--detach");
      await git(dir, "symbolic-ref", "HEAD", "refs/heads/unborn");
      await expect(
        guardWorkToLose(checkout, "recreating", dir, [])
      ).resolves.toStrictEqual([]);
    });

    it("allows an older clean worktree when main records submodule objects it has not fetched", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "--detach");
      await git(
        path.join(dir, "outer", "inner"),
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "new inner"
      );
      await git(
        path.join(dir, "outer"),
        "commit",
        "--quiet",
        "-am",
        "pin new inner"
      );
      await git(dir, "commit", "--quiet", "-am", "pin new outer");
      await expect(
        guardWorkToLose(checkout, "recreating", dir, [])
      ).resolves.toStrictEqual([]);
    });

    it("reads the main checkout only with ls-tree and rev-list, and fetches nothing in a submodule", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "--detach");
      const log = await logGitCalls();
      await expect(
        guardWorkToLose(checkout, { removing: "linked" }, dir, [])
      ).resolves.toStrictEqual([]);
      const calls = readLog(log);

      const inMain = calls.filter(
        (call) => call.startsWith(`-C ${dir} `) || call.startsWith(`-C ${dir}/`)
      );

      expect(
        inMain.map((call) => call.split(" ").slice(2, 4).join(" ")).toSorted()
      ).toStrictEqual([
        "ls-tree --format=%(objectname)",
        "ls-tree --format=%(objectname)",
        "rev-list -n",
        "rev-list -n",
      ]);
      expect(calls.join("\n")).not.toMatch(/ls-remote|fetch/u);
    });

    it("reads the commit of a submodule in an ordinary folder of its parent submodule from the commit that the main checkout records for that parent", async () => {
      const inner = await tmpRepo("inner");
      const outer = await tmpRepo("outer");
      await git(
        outer.dir,
        "-c",
        ALLOW_FILE_PROTOCOL,
        "submodule",
        "--quiet",
        "add",
        inner.origin,
        "libs/inner"
      );
      await git(outer.dir, "commit", "--quiet", "-m", "add inner");
      await git(outer.dir, "push", "--quiet", "origin", "main");
      const repo = await tmpRepo();
      await git(
        repo.dir,
        "-c",
        ALLOW_FILE_PROTOCOL,
        "submodule",
        "--quiet",
        "add",
        outer.origin,
        "outer"
      );
      await git(
        repo.dir,
        "-c",
        ALLOW_FILE_PROTOCOL,
        "submodule",
        "--quiet",
        "update",
        "--init",
        "--recursive"
      );
      await git(repo.dir, "commit", "--quiet", "-m", "add outer");
      const checkout = await linkedWorktree(repo.dir, "--detach");
      const mainOuter = path.join(repo.dir, "outer");
      const mainInner = path.join(mainOuter, "libs", "inner");
      const pushed = await git(mainInner, "rev-parse", "HEAD");
      await git(
        mainInner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private release"
      );
      await git(mainOuter, "commit", "--quiet", "-am", "pin private release");
      await git(repo.dir, "commit", "--quiet", "-am", "pin outer");
      const recordedOuter = await git(mainOuter, "rev-parse", "HEAD");
      await git(
        path.join(checkout, "outer"),
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        mainOuter,
        "HEAD"
      );
      await git(
        path.join(checkout, "outer"),
        "checkout",
        "--quiet",
        recordedOuter.trim()
      );
      await git(
        path.join(checkout, "outer", "libs", "inner"),
        "fetch",
        "--quiet",
        "--no-tags",
        mainInner,
        "HEAD"
      );
      await git(
        path.join(checkout, "outer", "libs", "inner"),
        "checkout",
        "--quiet",
        "FETCH_HEAD"
      );
      await git(checkout, "commit", "--quiet", "-am", "pin outer");
      await git(mainInner, "tag", "private-release");
      await git(mainInner, "checkout", "--quiet", pushed.trim());
      await git(
        mainInner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "other release"
      );
      await git(mainOuter, "commit", "--quiet", "-am", "pin other release");
      await expect(
        guardWorkToLose(checkout, { removing: "linked" }, repo.dir, [])
      ).resolves.toStrictEqual([]);
    });
  });
});
