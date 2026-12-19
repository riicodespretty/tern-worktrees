import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  gitShim,
  prepareRepos,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { updateSubmodules } from "@/git/submodules/submodules.ts";

const brokenGitfile = (dir: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, ".git"), "gitdir: ../nowhere\n");

  return path.join(dir, ".git");
};

const brokenSubmodules = async (dir: string) => {
  const outer = brokenGitfile(path.join(dir, "lib", "a"));
  const inner = brokenGitfile(path.join(dir, "lib", "a", "n"));
  brokenGitfile(path.join(dir, "not-a-path"));
  writeFileSync(
    path.join(dir, ".gitmodules"),
    '[submodule "a"]\n\tpath = lib/a\n\turl = not-a-path\n[submodule "valid"]\n\tpath = valid\n[submodule "missing"]\n\tpath = missing\n'
  );
  writeFileSync(
    path.join(dir, "lib", "a", ".gitmodules"),
    '[submodule "n"]\n\tpath = n\n'
  );
  await git(
    dir,
    "init",
    "--quiet",
    "--separate-git-dir",
    path.join(tempDir("gitdirs"), "valid"),
    path.join(dir, "valid")
  );

  return [outer, inner];
};

describe("git helpers", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  describe(updateSubmodules, () => {
    it("gives nothing and copies nothing without a .gitmodules file", async () => {
      const [root, worktree] = await Promise.all([
        tmpRepo("root"),
        tmpRepo("worktree"),
      ]);

      mkdirSync(path.join(root.dir, ".git", "modules", "x"), {
        recursive: true,
      });
      await expect(
        updateSubmodules(root.dir, worktree.dir)
      ).resolves.toStrictEqual([]);
      expect(
        existsSync(path.join(worktree.dir, ".git", "modules"))
      ).toBeFalsy();
    });

    it("copies the submodule git directories of the main checkout and removes the broken .git files at each depth", async () => {
      const [root, worktree] = await Promise.all([
        tmpRepo("root"),
        tmpRepo("worktree"),
      ]);

      mkdirSync(path.join(root.dir, ".git", "modules", "x"), {
        recursive: true,
      });
      const [outer, inner] = await brokenSubmodules(worktree.dir);
      await expect(
        updateSubmodules(root.dir, worktree.dir)
      ).resolves.toStrictEqual([]);
      expect(
        [
          outer,
          inner,
          path.join(worktree.dir, "not-a-path", ".git"),
          path.join(worktree.dir, "valid", ".git"),
          path.join(worktree.dir, ".git", "modules", "x"),
        ].map((file) => existsSync(file))
      ).toStrictEqual([false, false, true, true, true]);
    });

    it("warns and keeps the broken .git files when the main checkout has no submodule git directories to copy", async () => {
      const [root, worktree] = await Promise.all([
        tmpRepo("root"),
        tmpRepo("worktree"),
      ]);

      const broken = await brokenSubmodules(worktree.dir);
      await expect(
        updateSubmodules(root.dir, worktree.dir)
      ).resolves.toStrictEqual([
        `submodule repair failed: ENOENT: no such file or directory, lstat '${path.join(root.dir, ".git", "modules")}'`,
      ]);
      expect(broken.map((file) => existsSync(file))).toStrictEqual([
        true,
        true,
      ]);
    });

    it("warns with the trimmed git error when submodule update fails", async () => {
      const repo = await tmpRepo();
      await gitShim(
        `case " $* " in *" submodule update "*) echo x >&2; exit 1;; esac`
      );
      await expect(updateSubmodules(repo.dir, repo.dir)).resolves.toStrictEqual(
        ["submodule update failed: x"]
      );
    });

    it("gives the repair warning before the update warning when both fail", async () => {
      const [root, worktree] = await Promise.all([
        tmpRepo("root"),
        tmpRepo("worktree"),
      ]);

      await brokenSubmodules(worktree.dir);
      await gitShim(
        `case " $* " in *" submodule update "*) echo x >&2; exit 1;; esac`
      );
      await expect(
        updateSubmodules(root.dir, worktree.dir)
      ).resolves.toStrictEqual([
        `submodule repair failed: ENOENT: no such file or directory, lstat '${path.join(root.dir, ".git", "modules")}'`,
        "submodule update failed: x",
      ]);
    });
  });
});
