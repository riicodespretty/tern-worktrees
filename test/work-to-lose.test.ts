import { readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vite-plus/test";

import { gitSucceeds } from "@/git/git.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

import {
  git,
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

/**
 * A worktree and a main checkout with ignored files: a copy with the same bytes (`key.pem`, and `full.bin` of two full chunks), a changed `.env`,
 * a file that only the worktree holds, a symbolic link to the file at the same path in the main checkout, a file that is a directory in the main
 * checkout, and a file with a different last chunk.
 *
 * @returns The folder of the worktree as `dir` and the folder of the main checkout as `main`.
 */
const copiesOfMain = async (): Promise<{ dir: string; main: string }> => {
  await ignoreGlobally(".env", "*.pem", "*.bin", "secrets");
  const chunk = 64 * 1024;
  const full = Buffer.alloc(chunk * 2, 7);
  const ragged = Buffer.alloc(chunk * 3 + 5, 9);
  const changed = Buffer.from(ragged);
  changed[changed.length - 1] = 0;
  const { dir } = await tmpRepo();
  const main = tempDir("main");
  writeFiles(main, {
    ".env": "SECRET=1\n",
    "full.bin": full,
    "key.pem": "KEY-A\n",
    "link.pem": "KEY-A\n",
    "ragged.bin": ragged,
    "secrets/a": "x\n",
  });
  writeFiles(dir, {
    ".env": "SECRET=2\n",
    "full.bin": full,
    "key.pem": "KEY-A\n",
    "only.pem": "KEY-B\n",
    "ragged.bin": changed,
    secrets: "",
  });
  symlinkSync(path.join(main, "link.pem"), path.join(dir, "link.pem"));

  return { dir, main };
};

/**
 * Commits in `dir` and gives the short hash of the commit.
 *
 * @param dir - The folder of the checkout that gets the empty commit.
 * @returns The short hash of the new commit.
 */
const commitIn = async (dir: string): Promise<string> => {
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", "local only");
  const short = await git(dir, "rev-parse", "--short", "HEAD");

  return short.trim();
};

describe("work to lose", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(guardWorkToLose, () => {
    it("resolves no files for either operation in a clean worktree with pushed submodules", async () => {
      const dir = await nestedSubmodules();
      await expect(
        guardWorkToLose(dir, "recreating", dir, [])
      ).resolves.toStrictEqual([]);
      await expect(
        guardWorkToLose(dir, { removing: "linked" }, tempDir("main"), [])
      ).resolves.toStrictEqual([]);
    });

    it("stops both operations on unpushed commits and changes at each submodule depth, and stops teardown also on an ignored file", async () => {
      const dir = await nestedSubmodules();
      const outer = path.join(dir, "outer");
      const nested = path.join(outer, "inner");
      await git(nested, "switch", "--quiet", "-c", "work");
      await git(
        nested,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "local only"
      );
      const local = await git(nested, "rev-parse", "--short", "work");
      await git(nested, "switch", "--quiet", "--detach", "HEAD~1");
      writeFileSync(path.join(outer, "new.txt"), "x\n");
      await ignoreGlobally("secret.env");
      writeFileSync(path.join(outer, "secret.env"), "x\n");

      const changes = [
        " M outer",
        "outer: ?? new.txt",
        `outer/inner: unpushed ${local.trim()}`,
      ];

      const recreating = await rejection(
        guardWorkToLose(dir, "recreating", dir, [])
      );

      expect([recreating.code, recreating.message]).toStrictEqual([
        "dirty_worktree",
        `${dir} has work that recreating it would lose`,
      ]);
      expect(recreating.extra).toStrictEqual({
        changes,
        existing: dir,
        files: changes,
        hardToRebuild: [],
      });

      const removing = await rejection(
        guardWorkToLose(dir, { removing: "linked" }, tempDir("main"), [])
      );

      expect([removing.code, removing.message]).toStrictEqual([
        "dirty_worktree",
        `${dir} has work that removing it would lose`,
      ]);
      expect(removing.extra).toStrictEqual({
        changes,
        existing: dir,
        files: [...changes, "!! outer/secret.env"],
        hardToRebuild: ["outer/secret.env"],
      });
    });

    it("stops on the commit of a detached submodule HEAD that no remote holds", async () => {
      const dir = await nestedSubmodules();
      const outer = path.join(dir, "outer");
      await git(
        outer,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "detached work"
      );
      const head = await git(outer, "rev-parse", "--short", "HEAD");

      const error = await rejection(
        guardWorkToLose(dir, "recreating", dir, [])
      );

      expect(error.extra).toStrictEqual({
        changes: [" M outer", `outer: unpushed ${head.trim()}`],
        existing: dir,
        files: [" M outer", `outer: unpushed ${head.trim()}`],
        hardToRebuild: [],
      });
    });

    it("lists the submodules once", async () => {
      const dir = await nestedSubmodules();
      const log = await logGitCalls();
      await guardWorkToLose(dir, { removing: "linked" }, dir, []);
      expect(
        readLog(log).filter((call) => call.includes(" submodule foreach "))
      ).toHaveLength(1);
    });

    it("raises git_failed when it cannot list the submodules", async () => {
      const dir = await nestedSubmodules();
      writeFileSync(path.join(dir, ".gitmodules"), '[submodule "outer"\n');
      const failure = guardWorkToLose(dir, "recreating", dir, []);
      await expect(failure).rejects.toMatchObject({ code: "git_failed" });
      await expect(failure).rejects.toThrow(/bad config line/u);
    });

    it("raises git_failed when it cannot read the commits of a submodule", async () => {
      const dir = await nestedSubmodules();
      await git(
        path.join(dir, "outer"),
        "symbolic-ref",
        "HEAD",
        "refs/heads/unborn"
      );
      const failure = guardWorkToLose(dir, "recreating", dir, []);
      await expect(failure).rejects.toMatchObject({ code: "git_failed" });
      await expect(failure).rejects.toThrow(/unknown revision/u);
    });

    it("raises git_failed outside a repo", async () => {
      const dir = tempDir("plain");
      await expect(
        guardWorkToLose(dir, "recreating", dir, [])
      ).rejects.toMatchObject({ code: "git_failed" });
      await expect(
        guardWorkToLose(dir, { removing: "linked" }, tempDir("main"), [])
      ).rejects.toMatchObject({ code: "git_failed" });
    });

    it("gives relocate each ignored file outside the rebuildable dirs to carry, in submodules at each depth too", async () => {
      const dir = await nestedSubmodules();
      await ignoreGlobally(
        ".env*",
        "*.pem",
        "local.settings.json",
        "secrets/",
        "node_modules",
        "dist",
        "build",
        "coverage",
        ".DS_Store",
        ".cache",
        ".next",
        ".nuxt",
        ".output",
        ".turbo",
        ".pytest_cache",
        ".ruff_cache",
        ".mypy_cache",
        "__pycache__",
        ".venv",
        "*.tsbuildinfo"
      );

      const rebuildable = [
        "node_modules/x/index.js",
        "dist/app.js",
        "build/a",
        "coverage/lcov.info",
        "src/.DS_Store",
        ".cache/c",
        ".next/n",
        ".nuxt/n",
        ".output/o",
        ".turbo/t",
        "outer/build/out.o",
        "outer/inner/.cache/c",
        "outer/.pytest_cache/v/cache",
        "outer/.ruff_cache/entry",
        "outer/inner/.mypy_cache/module.json",
        "outer/inner/__pycache__/module.pyc",
        "outer/.venv/lib/package.py",
        "outer/inner/tsconfig.tsbuildinfo",
      ];

      const files = [
        ".env",
        "secrets/a.pem",
        "secrets/deep/b.txt",
        "outer/.env.local",
        "outer/inner/local.settings.json",
        "outer/inner/secrets/k.txt",
        ...rebuildable,
      ];

      writeFiles(dir, Object.fromEntries(files.map((file) => [file, "x\n"])));
      symlinkSync("missing", path.join(dir, ".env.link"));
      const carried = await guardWorkToLose(dir, "recreating", dir, []);
      expect(carried.toSorted()).toStrictEqual([
        ".env",
        ".env.link",
        "outer/.env.local",
        "outer/inner/local.settings.json",
        "outer/inner/secrets/k.txt",
        "secrets/a.pem",
        "secrets/deep/b.txt",
      ]);
    });

    it("carries ignored files whose parent or filename only resembles tool output", async () => {
      await ignoreGlobally(
        "*.tsbuildinfo",
        "*.tsbuildinfo.bak",
        ".venv-backup"
      );
      const { dir } = await tmpRepo();
      writeFiles(dir, {
        ".venv-backup/.env": "SECRET=2\n",
        "private.tsbuildinfo/.env": "SECRET=1\n",
        "tsconfig.tsbuildinfo.bak": "local\n",
      });
      const carried = await guardWorkToLose(dir, "recreating", dir, []);
      expect(carried.toSorted()).toStrictEqual([
        ".venv-backup/.env",
        "private.tsbuildinfo/.env",
        "tsconfig.tsbuildinfo.bak",
      ]);
    });

    it("treats the segments that the options file adds as rebuildable, in submodules too", async () => {
      const dir = await nestedSubmodules();
      await ignoreGlobally(
        "test-results",
        "server.log",
        ".env",
        "test-results.bak"
      );
      writeFiles(dir, {
        ".env": "x\n",
        "outer/inner/test-results/x": "x\n",
        "outer/server.log": "x\n",
        "test-results.bak/.env": "x\n",
        "test-results/r.xml": "x\n",
      });

      const carried = await guardWorkToLose(dir, "recreating", dir, [
        "test-results",
        "server.log",
      ]);

      expect(carried.toSorted()).toStrictEqual([
        ".env",
        "test-results.bak/.env",
      ]);
    });

    it("does not stop teardown on a copy with the same bytes as the file at the same path in the main checkout", async () => {
      const { dir, main } = await copiesOfMain();

      const error = await rejection(
        guardWorkToLose(dir, { removing: "linked" }, main, [])
      );

      // SAFETY: guardWorkToLose sets `hardToRebuild` to the string[] of blocking files.
      const hardToRebuild = error.extra.hardToRebuild as string[];
      expect(hardToRebuild.toSorted()).toStrictEqual([
        ".env",
        "link.pem",
        "only.pem",
        "ragged.bin",
        "secrets",
      ]);
      expect(error.extra).toStrictEqual({
        changes: [],
        existing: dir,
        files: hardToRebuild.map((file) => `!! ${file}`),
        hardToRebuild,
      });
    });

    it("does not stop teardown on a copy with the same bytes as the file at the same path in the main checkout, in submodules at each depth too", async () => {
      const dir = await nestedSubmodules();
      await ignoreGlobally(".env.local");
      const main = tempDir("main");
      writeFiles(main, {
        "outer/.env.local": "SECRET=1\n",
        "outer/inner/.env.local": "SECRET=1\n",
      });
      writeFiles(dir, {
        "outer/.env.local": "SECRET=1\n",
        "outer/inner/.env.local": "SECRET=2\n",
      });

      const error = await rejection(
        guardWorkToLose(dir, { removing: "linked" }, main, [])
      );

      expect(error.extra).toStrictEqual({
        changes: [],
        existing: dir,
        files: ["!! outer/inner/.env.local"],
        hardToRebuild: ["outer/inner/.env.local"],
      });
    });

    it("gives relocate each copy to carry", async () => {
      const { dir } = await copiesOfMain();
      const carried = await guardWorkToLose(dir, "recreating", dir, []);
      expect(carried.toSorted()).toStrictEqual([
        ".env",
        "full.bin",
        "key.pem",
        "link.pem",
        "only.pem",
        "ragged.bin",
        "secrets",
      ]);
    });

    it("stops relocate on changes alone, and teardown on a hard-to-rebuild file alone", async () => {
      const repo = await tmpRepo();
      writeFileSync(path.join(repo.dir, "a"), "x\n");

      const changesOnly = await rejection(
        guardWorkToLose(repo.dir, "recreating", repo.dir, [])
      );

      expect(changesOnly.extra).toStrictEqual({
        changes: ["?? a"],
        existing: repo.dir,
        files: ["?? a"],
        hardToRebuild: [],
      });
      const other = await tmpRepo("other");
      await ignoreGlobally(".env");
      writeFileSync(path.join(other.dir, ".env"), "SECRET=1\n");

      const hardToRebuildOnly = await rejection(
        guardWorkToLose(other.dir, { removing: "linked" }, tempDir("main"), [])
      );

      expect(hardToRebuildOnly.extra).toStrictEqual({
        changes: [],
        existing: other.dir,
        files: ["!! .env"],
        hardToRebuild: [".env"],
      });
    });

    it("closes each file it compares", async () => {
      const repo = await tmpRepo();
      const mainCheckout = tempDir("main");
      await ignoreGlobally("*.env");
      const names = Array.from({ length: 200 }, (_, index) => `${index}.env`);

      for (const name of names) {
        writeFileSync(path.join(repo.dir, name), `${name}\n`);
        writeFileSync(path.join(mainCheckout, name), `${name}\n`);
      }

      const openBefore = readdirSync("/dev/fd").length;
      await expect(
        guardWorkToLose(repo.dir, { removing: "linked" }, mainCheckout, [])
      ).resolves.toStrictEqual([]);
      expect(readdirSync("/dev/fd").length - openBefore).toBeLessThan(
        names.length / 2
      );
    });
  });

  describe("own commits of a checkout", () => {
    it("stops the teardown of a checkout on its commits that no remote and no local branch of the main checkout holds, after the status lines", async () => {
      const { dir } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "commit", "--quiet", "--allow-empty", "-m", "local only");
      const short = await git(dir, "rev-parse", "--short", "HEAD");
      const commit = short.trim();

      const clean = await rejection(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      );

      expect(clean.extra).toStrictEqual({
        changes: [`unpushed ${commit}`],
        existing: dir,
        files: [`unpushed ${commit}`],
        hardToRebuild: [],
      });
      writeFileSync(path.join(dir, "x"), "x\n");

      const dirty = await rejection(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      );

      expect(dirty.extra).toMatchObject({
        changes: ["?? x", `unpushed ${commit}`],
      });
    });

    it("lets a checkout go when a local branch of the main checkout holds its commit", async () => {
      const { dir } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "commit", "--quiet", "--allow-empty", "-m", "kept");
      await git(main, "fetch", "--quiet", dir, "HEAD:refs/heads/keep");
      await expect(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      ).resolves.toStrictEqual([]);
    });

    it("counts a checkout commit that only its own remote branch held, after a fetch moves that branch back to origin, and not when the fetch fails", async () => {
      const { dir, origin } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "switch", "--quiet", "--detach");
      const commit = await commitIn(dir);
      await git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
      await git(dir, "switch", "--quiet", "main");
      await git(dir, "remote", "set-url", "origin", tempDir("gone"));
      await expect(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      ).resolves.toStrictEqual([]);
      await git(dir, "remote", "set-url", "origin", origin);
      await expect(
        rejection(guardWorkToLose(dir, { removing: "checkout" }, main, []))
      ).resolves.toMatchObject({ extra: { changes: [`unpushed ${commit}`] } });
    });

    it("counts a checkout commit that only a remote branch held when origin deleted that branch", async () => {
      const { dir, origin } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "switch", "--quiet", "-c", "feat");
      const commit = await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feat");
      await git(dir, "switch", "--quiet", "main");
      await git(dir, "branch", "--quiet", "-D", "feat");
      await git(origin, "update-ref", "-d", "refs/heads/feat");
      await expect(
        rejection(guardWorkToLose(dir, { removing: "checkout" }, main, []))
      ).resolves.toMatchObject({ extra: { changes: [`unpushed ${commit}`] } });
      await expect(
        gitSucceeds(
          dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/remotes/origin/feat"
        )
      ).resolves.toBeFalsy();
    });

    it("does not count the commit of a detached HEAD in a linked worktree", async () => {
      const { dir } = await tmpRepo();
      await git(dir, "switch", "--quiet", "--detach");
      await git(dir, "commit", "--quiet", "--allow-empty", "-m", "detached");
      await expect(
        guardWorkToLose(dir, { removing: "linked" }, tempDir("main"), [])
      ).resolves.toStrictEqual([]);
    });

    it("counts a checkout commit that only a detached HEAD holds", async () => {
      const { dir } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "switch", "--quiet", "--detach");
      const commit = await commitIn(dir);
      await expect(
        rejection(guardWorkToLose(dir, { removing: "checkout" }, main, []))
      ).resolves.toMatchObject({ extra: { changes: [`unpushed ${commit}`] } });
    });

    it("counts a checkout commit that only a local branch holds, with HEAD on a pushed commit", async () => {
      const { dir } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "switch", "--quiet", "-c", "side");
      const commit = await commitIn(dir);
      await git(dir, "switch", "--quiet", "main");
      await expect(
        rejection(guardWorkToLose(dir, { removing: "checkout" }, main, []))
      ).resolves.toMatchObject({ extra: { changes: [`unpushed ${commit}`] } });
    });

    it("counts a checkout commit that only a tag holds, and not when the main checkout has that tag", async () => {
      const { dir } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "switch", "--quiet", "--detach");
      const commit = await commitIn(dir);
      await git(dir, "tag", "keep");
      await git(dir, "switch", "--quiet", "main");
      await expect(
        rejection(guardWorkToLose(dir, { removing: "checkout" }, main, []))
      ).resolves.toMatchObject({ extra: { changes: [`unpushed ${commit}`] } });
      await git(main, "fetch", "--quiet", dir, "refs/tags/keep:refs/tags/keep");
      await expect(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      ).resolves.toStrictEqual([]);
    });

    it("does not count a commit or a stash entry of a checkout whose object the main checkout holds, also when no ref of the main checkout holds it", async () => {
      const { dir } = await tmpRepo();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "switch", "--quiet", "-c", "side");
      await commitIn(dir);
      writeFileSync(path.join(dir, "README.md"), "stashed\n");
      await git(dir, "stash", "push", "--quiet");
      await git(
        main,
        "fetch",
        "--quiet",
        dir,
        "side:refs/heads/copied",
        "refs/stash:refs/heads/stashed"
      );
      await git(main, "branch", "--quiet", "-D", "copied", "stashed");
      await expect(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      ).resolves.toStrictEqual([]);
    });

    it("lists the stash entries of a checkout after its commits and before the submodule entries, and none for a linked worktree", async () => {
      const dir = await nestedSubmodules();
      const { dir: main } = await tmpRepo("main");
      await git(dir, "push", "--quiet", "origin", "main");
      const commit = await commitIn(dir);
      writeFileSync(path.join(dir, "README.md"), "stashed\n");
      await git(dir, "stash", "push", "--quiet");
      const stashed = await git(dir, "rev-parse", "--short", "refs/stash");
      writeFileSync(path.join(dir, "x"), "x\n");
      writeFileSync(path.join(dir, "outer", "y"), "y\n");

      const error = await rejection(
        guardWorkToLose(dir, { removing: "checkout" }, main, [])
      );

      expect(error.extra).toMatchObject({
        changes: [
          " M outer",
          "?? x",
          `unpushed ${commit}`,
          `stash ${stashed.trim()}`,
          "outer: ?? y",
        ],
      });

      const linked = await rejection(
        guardWorkToLose(dir, { removing: "linked" }, tempDir("main"), [])
      );

      expect(linked.extra).toMatchObject({
        changes: [" M outer", "?? x", "outer: ?? y"],
      });
    });
  });
});
