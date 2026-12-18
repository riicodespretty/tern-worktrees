import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vite-plus/test";

import { must } from "@/core/proc.ts";
import { gitRun } from "@/git/git.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

import {
  ALLOW_FILE_PROTOCOL,
  git,
  gitShim,
  ignoreGlobally,
  logGitCalls,
  nestedSubmodules,
  readLog,
  rejection,
  tempDir,
  tmpRepo,
  useSandbox,
  writeFiles,
} from "./helpers.ts";

/** True when the tests run as root, who can read a folder with mode `000`. */
const AS_ROOT = process.getuid?.() === 0;

/**
 * Adds a linked worktree of the main checkout `dir` at a new folder, with its submodules initialized at each depth. Returns its folder.
 *
 * @param dir - The folder of the main checkout.
 * @param flags - The flags that `git worktree add` gets before the new folder.
 * @returns The folder of the new linked worktree.
 */
const linkedWorktree = async (
  dir: string,
  ...flags: string[]
): Promise<string> => {
  const checkout = tempDir("feature");
  await git(dir, "worktree", "add", "--quiet", ...flags, checkout);
  await git(
    checkout,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "update",
    "--init",
    "--recursive"
  );

  return checkout;
};

/**
 * A main checkout with the submodule at `sub`, and a linked worktree where it is not initialized.
 *
 * @param sub - The path of the submodule in the repository, `vendor` by default.
 * @returns The folder of the linked worktree as `checkout` and the folder of the main checkout as `main`.
 */
const uninitializedSubmodule = async (
  sub = "vendor"
): Promise<{ checkout: string; main: string }> => {
  const vendor = await tmpRepo("vendor");
  const repo = await tmpRepo();
  await git(
    repo.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "add",
    vendor.origin,
    sub
  );
  await git(repo.dir, "commit", "--quiet", "-m", "add vendor");
  const checkout = tempDir("feature");
  await git(repo.dir, "worktree", "add", "--quiet", "--detach", checkout);

  return { checkout, main: repo.dir };
};

/**
 * A main checkout with the submodule `outer`, which holds the submodule `inner`, and a linked worktree where only `outer` is initialized.
 *
 * @returns The folder of the linked worktree as `checkout` and the folder of the main checkout as `main`.
 */
const uninitializedNestedSubmodule = async (): Promise<{
  checkout: string;
  main: string;
}> => {
  const inner = await tmpRepo("inner");
  const outer = await tmpRepo("outer");
  await git(
    outer.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "add",
    inner.dir,
    "inner"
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
  const checkout = tempDir("feature");
  await git(repo.dir, "worktree", "add", "--quiet", "--detach", checkout);
  await git(
    checkout,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "update",
    "--init",
    "outer"
  );

  return { checkout, main: repo.dir };
};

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

  describe("commits that the main checkout does not keep", () => {
    it("counts a recorded submodule commit that the submodule folder of the main checkout holds with no ref on it", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "--detach");
      const mainOuter = path.join(dir, "outer");
      await git(mainOuter, "switch", "--quiet", "--detach");
      await git(
        mainOuter,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private release"
      );
      const recorded = await git(mainOuter, "rev-parse", "HEAD");
      await git(dir, "commit", "--quiet", "-am", "pin private release");
      await git(mainOuter, "switch", "--quiet", "--detach", "HEAD~1");
      const outer = path.join(checkout, "outer");
      await git(
        outer,
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        mainOuter,
        recorded.trim()
      );
      await git(outer, "switch", "--quiet", "--detach", recorded.trim());
      await git(checkout, "commit", "--quiet", "-am", "pin private release");
      const short = await git(outer, "rev-parse", "--short", "HEAD");

      const error = await rejection(
        guardWorkToLose(checkout, "recreating", dir, [])
      );

      expect(error.extra.changes).toContain(`outer: unpushed ${short.trim()}`);
    });

    it("does not trust gitlinks added only in another worktree, including nested submodules", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "--detach");
      await git(dir, "switch", "--quiet", "--detach", "HEAD~1");
      const inner = path.join(checkout, "outer", "inner");
      await git(
        inner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private nested release"
      );
      const commit = await git(inner, "rev-parse", "--short", "HEAD");
      await git(
        path.join(checkout, "outer"),
        "commit",
        "--quiet",
        "-am",
        "pin nested release"
      );
      await git(checkout, "commit", "--quiet", "-am", "pin outer release");

      const error = await rejection(
        guardWorkToLose(checkout, "recreating", dir, [])
      );

      expect(error.code).toBe("dirty_worktree");
      expect(error.extra.files).toContain(
        `outer/inner: unpushed ${commit.trim()}`
      );
    });

    it("keeps a submodule commit whose only object copy is in the worktree after main merges its gitlink", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "-b", "feature");
      const outer = path.join(checkout, "outer");
      await git(
        outer,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private release"
      );
      const commit = await git(outer, "rev-parse", "--short", "HEAD");
      await git(checkout, "commit", "--quiet", "-am", "pin private release");
      await git(dir, "merge", "--quiet", "feature");
      await expect(
        guardWorkToLose(checkout, "recreating", dir, [])
      ).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: { files: [`outer: unpushed ${commit.trim()}`] },
      });
    });

    it("keeps a nested commit whose object is missing from main even after main checks out the outer gitlink", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "-b", "feature");
      const outer = path.join(checkout, "outer");
      const inner = path.join(outer, "inner");
      writeFileSync(
        path.join(inner, "private.txt"),
        "worktree-only nested work\n"
      );
      await git(inner, "add", "private.txt");
      await git(inner, "commit", "--quiet", "-m", "private nested work");
      const commit = await git(inner, "rev-parse", "--short", "HEAD");
      const object = await git(inner, "rev-parse", "HEAD");
      await git(outer, "commit", "--quiet", "-am", "pin nested work");
      await git(checkout, "commit", "--quiet", "-am", "pin outer work");
      await git(dir, "merge", "--quiet", "feature");
      await git(
        path.join(dir, "outer"),
        "-c",
        ALLOW_FILE_PROTOCOL,
        "fetch",
        "--quiet",
        "--no-recurse-submodules",
        outer,
        "HEAD"
      );
      await git(
        dir,
        "-c",
        ALLOW_FILE_PROTOCOL,
        "-c",
        "fetch.recurseSubmodules=false",
        "submodule",
        "update",
        "--init"
      );
      await expect(
        git(
          path.join(dir, "outer", "inner"),
          "cat-file",
          "-e",
          `${object.trim()}^{commit}`
        )
      ).rejects.toThrow(/Not a valid object name/u);

      const error = await rejection(
        guardWorkToLose(checkout, "recreating", dir, [])
      );

      expect(error.code).toBe("dirty_worktree");
      expect(error.extra.files).toContain(
        `outer/inner: unpushed ${commit.trim()}`
      );
    });

    it("does not use a ref named null when main records no submodule history", async () => {
      const dir = await nestedSubmodules();
      const checkout = await linkedWorktree(dir, "--detach");
      const inner = path.join(checkout, "outer", "inner");
      await git(
        inner,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "private inner"
      );
      const commit = await git(inner, "rev-parse", "--short", "HEAD");
      await git(inner, "tag", "null");
      const outer = path.join(checkout, "outer");
      await git(outer, "commit", "--quiet", "-am", "pin private inner");
      await git(outer, "tag", "null");
      await git(checkout, "commit", "--quiet", "-am", "pin outer");
      await git(
        path.join(dir, "outer"),
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        outer,
        "refs/tags/null:refs/tags/null"
      );
      await git(
        path.join(dir, "outer", "inner"),
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        inner,
        "refs/tags/null:refs/tags/null"
      );
      await git(dir, "switch", "--quiet", "--detach", "HEAD~1");

      const error = await rejection(
        guardWorkToLose(checkout, "recreating", dir, [])
      );

      expect(error.extra.files).toContain(
        `outer/inner: unpushed ${commit.trim()}`
      );
    });
  });

  describe("in submodule folders that are not initialized", () => {
    it("stops both operations with git_failed when a gitlink path cannot be decoded without loss", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      await gitShim(
        `if [ "$3 $5" = 'ls-files --stage' ]; then printf '160000 0000000000000000000000000000000000000000 0\\tvendor-\\377\\0'; exit 0; fi`
      );

      const errors = await Promise.all(
        (["recreating", { removing: "linked" }] as const).map(
          async (operation) =>
            await rejection(guardWorkToLose(checkout, operation, main, []))
        )
      );

      for (const error of errors) {
        expect([error.code, error.message]).toStrictEqual([
          "git_failed",
          expect.stringMatching(/path name.*UTF-8/u),
        ]);
      }
    });

    it("reads gitlinks when a tracked file that is not a submodule has a name that is not UTF-8", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      await must(
        [
          "sh",
          "-c",
          `blob=$(echo hi | git hash-object -w --stdin) && git update-index --add --cacheinfo "100644,$blob,docs/caf$(printf '\\351').txt"`,
        ],
        "git_failed",
        {
          cwd: main,
        }
      );
      await git(main, "commit", "--quiet", "-m", "latin-1 name");
      await git(
        checkout,
        "sparse-checkout",
        "set",
        "--no-cone",
        "/*",
        "!/docs/"
      );
      await git(checkout, "checkout", "--quiet", "--detach", "main");
      await expect(
        guardWorkToLose(checkout, "recreating", main, [])
      ).resolves.toStrictEqual([]);
      await expect(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      ).resolves.toStrictEqual([]);
      writeFiles(checkout, { "vendor/notes.md": "notes\n" });

      const error = await rejection(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      );

      expect(error.extra).toStrictEqual({
        changes: [],
        existing: checkout,
        files: ["!! vendor/notes.md"],
        hardToRebuild: ["vendor/notes.md"],
      });
    });

    it("stops teardown on each file at each depth", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      writeFiles(checkout, {
        "vendor/draft/x.txt": "draft\n",
        "vendor/notes.md": "notes\n",
      });

      const error = await rejection(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      );

      expect([error.code, error.message]).toStrictEqual([
        "dirty_worktree",
        `${checkout} has work that removing it would lose`,
      ]);
      expect(error.extra.changes).toStrictEqual([]);
      expect(
        [error.extra.hardToRebuild].flat().map(String).toSorted()
      ).toStrictEqual(["vendor/draft/x.txt", "vendor/notes.md"]);
    });

    it("stops relocate on each file, carries none of them, and still carries the ignored files", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      await ignoreGlobally(".env");
      writeFiles(checkout, {
        ".env": "SECRET=1\n",
        "vendor/notes.md": "notes\n",
      });

      const error = await rejection(
        guardWorkToLose(checkout, "recreating", main, [])
      );

      expect([error.code, error.message]).toStrictEqual([
        "dirty_worktree",
        `${checkout} has work that recreating it would lose`,
      ]);
      expect(error.extra).toStrictEqual({
        changes: [],
        existing: checkout,
        files: ["!! vendor/notes.md"],
        hardToRebuild: ["vendor/notes.md"],
      });
      rmSync(path.join(checkout, "vendor", "notes.md"));
      await expect(
        guardWorkToLose(checkout, "recreating", main, [])
      ).resolves.toStrictEqual([".env"]);
    });

    it("stops teardown on a file in a folder that is not initialized inside an initialized submodule", async () => {
      const { checkout, main } = await uninitializedNestedSubmodule();
      writeFiles(checkout, { "outer/inner/notes.md": "notes\n" });

      const error = await rejection(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      );

      expect(error.extra).toStrictEqual({
        changes: [],
        existing: checkout,
        files: ["!! outer/inner/notes.md"],
        hardToRebuild: ["outer/inner/notes.md"],
      });
    });

    it("stops teardown on build output and on the segments of the options file in such a folder", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      writeFiles(checkout, {
        "vendor/node_modules/x.js": "x\n",
        "vendor/test-results/r.xml": "r\n",
      });

      const error = await rejection(
        guardWorkToLose(checkout, { removing: "linked" }, main, [
          "test-results",
        ])
      );

      expect(
        [error.extra.hardToRebuild].flat().map(String).toSorted()
      ).toStrictEqual([
        "vendor/node_modules/x.js",
        "vendor/test-results/r.xml",
      ]);
    });

    it("stops neither operation on an empty folder, and only on the deletion when it is missing", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      await expect(
        guardWorkToLose(checkout, "recreating", main, [])
      ).resolves.toStrictEqual([]);
      await expect(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      ).resolves.toStrictEqual([]);
      rmSync(path.join(checkout, "vendor"), { recursive: true });

      const deleted = {
        changes: [" D vendor"],
        existing: checkout,
        files: [" D vendor"],
        hardToRebuild: [],
      };

      await expect(
        rejection(guardWorkToLose(checkout, "recreating", main, []))
      ).resolves.toMatchObject({ code: "dirty_worktree", extra: deleted });
      await expect(
        rejection(guardWorkToLose(checkout, { removing: "linked" }, main, []))
      ).resolves.toMatchObject({ code: "dirty_worktree", extra: deleted });
    });

    it("gives the status of a folder whose parent became a file, as for a missing folder", async () => {
      const { checkout, main } = await uninitializedSubmodule("lib/vendor");
      rmSync(path.join(checkout, "lib"), { recursive: true });
      writeFiles(checkout, { lib: "f\n" });

      const lost = {
        changes: [" D lib/vendor", "?? lib"],
        existing: checkout,
        files: [" D lib/vendor", "?? lib"],
        hardToRebuild: [],
      };

      await expect(
        rejection(guardWorkToLose(checkout, "recreating", main, []))
      ).resolves.toMatchObject({ code: "dirty_worktree", extra: lost });
      await expect(
        rejection(guardWorkToLose(checkout, { removing: "linked" }, main, []))
      ).resolves.toMatchObject({ code: "dirty_worktree", extra: lost });
    });

    it("stops teardown on a file at the path of a submodule that is not initialized", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      rmSync(path.join(checkout, "vendor"), { recursive: true });
      writeFiles(checkout, { vendor: "notes\n" });

      const error = await rejection(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      );

      expect(error.extra.hardToRebuild).toStrictEqual(["vendor"]);
    });

    it("does not stop teardown on a file with the same bytes at the same path in the main checkout", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      writeFiles(main, { "vendor/notes.md": "notes\n" });
      writeFiles(checkout, { "vendor/notes.md": "notes\n" });
      await expect(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      ).resolves.toStrictEqual([]);
      writeFiles(checkout, { "vendor/notes.md": "edited\n" });
      await expect(
        rejection(guardWorkToLose(checkout, { removing: "linked" }, main, []))
      ).resolves.toMatchObject({
        extra: { hardToRebuild: ["vendor/notes.md"] },
      });
    });

    it.skipIf(AS_ROOT)(
      "stops both operations on a submodule folder below a folder that cannot be read, as one entry",
      async () => {
        const { checkout, main } = await uninitializedSubmodule("lib/vendor");
        chmodSync(path.join(checkout, "lib"), 0o000);

        try {
          const errors = await Promise.all(
            (["recreating", { removing: "linked" }] as const).map(
              async (operation) =>
                await rejection(guardWorkToLose(checkout, operation, main, []))
            )
          );

          expect(
            errors.map((error) => error.extra.hardToRebuild)
          ).toStrictEqual([["lib/vendor/"], ["lib/vendor/"]]);
        } finally {
          chmodSync(path.join(checkout, "lib"), 0o755);
        }
      }
    );

    it.skipIf(AS_ROOT)(
      "stops both operations on a folder that cannot be read, as one entry",
      async () => {
        const { checkout, main } = await uninitializedSubmodule();
        writeFiles(checkout, { "vendor/draft/x.txt": "draft\n" });
        chmodSync(path.join(checkout, "vendor", "draft"), 0o000);

        try {
          const errors = await Promise.all(
            (["recreating", { removing: "linked" }] as const).map(
              async (operation) =>
                await rejection(guardWorkToLose(checkout, operation, main, []))
            )
          );

          const extra = {
            changes: [],
            existing: checkout,
            files: ["!! vendor/draft/"],
            hardToRebuild: ["vendor/draft/"],
          };

          expect(
            errors.map((error) => [error.code, error.extra])
          ).toStrictEqual([
            ["dirty_worktree", extra],
            ["dirty_worktree", extra],
          ]);
        } finally {
          chmodSync(path.join(checkout, "vendor", "draft"), 0o755);
        }
      }
    );

    it("lists each file once when the folder has a merge conflict", async () => {
      const { checkout, main } = await uninitializedSubmodule();
      const vendor = path.join(main, "vendor");
      await git(vendor, "commit", "--quiet", "--allow-empty", "-m", "theirs");
      const theirs = await git(vendor, "rev-parse", "HEAD");
      await git(vendor, "switch", "--quiet", "--detach", "HEAD~1");
      await git(vendor, "commit", "--quiet", "--allow-empty", "-m", "ours");
      await git(main, "commit", "--quiet", "-am", "pin ours");
      await git(
        checkout,
        "update-index",
        "--cacheinfo",
        `160000,${theirs.trim()},vendor`
      );
      await git(checkout, "commit", "--quiet", "-m", "pin theirs");
      await gitRun(checkout, "merge", "--quiet", "main");
      writeFiles(checkout, { "vendor/notes.md": "notes\n" });

      const error = await rejection(
        guardWorkToLose(checkout, { removing: "linked" }, main, [])
      );

      expect(error.extra).toStrictEqual({
        changes: ["UU vendor"],
        existing: checkout,
        files: ["UU vendor", "!! vendor/notes.md"],
        hardToRebuild: ["vendor/notes.md"],
      });
    });
  });
});
