import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  contract,
  git,
  gitShim,
  ignoreGlobally,
  logGitCalls,
  managedPath,
  prepareRepos,
  prepareSubmoduleRepo,
  readLog,
  submoduleRepo,
  subWorktree,
  tempDir,
  ternLog,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/remove/remove.ts";
import {
  addFeature,
  setTeardown,
  setUpRemoval,
} from "@/commands/remove/test/remove.test-utils.ts";

let repo: RepoFixture;

const shimForcedRemove = async (action: string) => {
  await gitShim(
    `if [ "$3 $4 $5 $6" = "worktree remove --force --force" ]; then ${action}; fi`
  );
};

describe("remove command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpRemoval());
  });

  describe("failures and --force", () => {
    it("keeps a worktree with an untracked file and its tabs without --force", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeFileSync(path.join(dir, ".setup-ran"), "x\n");
      await expect(run([dir])).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: {
          changes: ["?? .setup-ran"],
          existing: dir,
          files: ["?? .setup-ran"],
          hardToRebuild: [],
        },
        message: `${dir} has work that removing it would lose`,
      });
      await expect(run([dir, "--keep-tab"])).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: { files: ["?? .setup-ran"] },
      });
      expect(existsSync(path.join(dir, ".setup-ran"))).toBeTruthy();
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    });

    it("keeps an untracked file that status.showUntrackedFiles hides", async () => {
      const dir = await addFeature();
      await git(repo.dir, "config", "status.showUntrackedFiles", "no");
      writeFileSync(path.join(dir, "draft.txt"), "draft\n");
      await expect(run([dir])).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: {
          changes: ["?? draft.txt"],
          files: ["?? draft.txt"],
          hardToRebuild: [],
        },
      });
      expect(readFileSync(path.join(dir, "draft.txt"), "utf-8")).toBe(
        "draft\n"
      );
    });

    it("removes the real worktree when given a symbolic link to it", async () => {
      const dir = await addFeature();
      const alias = managedPath("alias");
      symlinkSync(dir, alias);
      await expect(run([alias, "--force"])).resolves.toMatchObject({
        branch: "feature/x",
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("removes a dirty worktree and closes its tabs with --force, and leaves other stale records alone", async () => {
      const stale = path.join(tempDir("stale"), "wt");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        stale,
        "main"
      );
      rmSync(stale, { recursive: true });
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeFileSync(path.join(dir, "junk.txt"), "x\n");
      await expect(run([dir, "--force"])).resolves.toMatchObject({
        closedBlocks: [1],
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.toContain(stale);
    });

    it("does not force a locked worktree without --force", async () => {
      const dir = await addFeature();
      await git(repo.dir, "worktree", "lock", dir);
      const failure = run([dir]);
      await expect(failure).rejects.toMatchObject({ code: "git_failed" });
      await expect(failure).rejects.toThrow(/locked/u);
      expect(existsSync(dir)).toBeTruthy();
    });

    it("reports the trimmed refusal of git for a clean worktree and does not force it", async () => {
      const dir = await addFeature();
      await gitShim(
        `if [ "$5 $6" = "worktree remove" ]; then printf 'fatal: refused\\n\\n' >&2; exit 1; fi`
      );
      await expect(run([dir])).rejects.toMatchObject({
        code: "git_failed",
        message: "fatal: refused",
      });
      expect(existsSync(dir)).toBeTruthy();
    });

    it("deletes a moved worktree with --force and prunes its record", async () => {
      const old = await addFeature();
      const moved = managedPath("moved");
      renameSync(old, moved);
      await expect(run([moved])).rejects.toThrow(/is not a working tree/u);
      await expect(run([moved, "--force"])).resolves.toMatchObject({
        branch: "feature/x",
        branchDeleted: true,
        branchKept: null,
        removed: moved,
      });
      expect(existsSync(moved)).toBeFalsy();
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(old);
    });

    it("goes on when git deletes the worktree and then fails", async () => {
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      await shimForcedRemove('rm -rf "$7"; exit 1');
      await expect(run([dir, "--force"])).resolves.toStrictEqual({
        branch: "feature/x",
        branchDeleted: true,
        branchKept: null,
        closedBlocks: [1],
        removed: dir,
        repo: repo.dir,
        warnings: [],
      });
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(dir);
    });

    it("deletes the worktree when git succeeds but leaves it", async () => {
      const dir = await addFeature();
      await shimForcedRemove("exit 0");
      await expect(run([dir, "--force"])).resolves.toMatchObject({
        branchDeleted: true,
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(dir);
    });

    it("stops on ignored files that are hard to rebuild before git deletes them, and lists them with the other changes", async () => {
      await ignoreGlobally(".env", "node_modules");
      const dir = await addFeature();
      writeTernLs({ work: [dir] });
      writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
      mkdirSync(path.join(dir, "node_modules"));
      writeFileSync(path.join(dir, "node_modules", "x.js"), "x\n");
      await expect(run([dir])).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: {
          changes: [],
          existing: dir,
          files: ["!! .env"],
          hardToRebuild: [".env"],
        },
        message: `${dir} has work that removing it would lose`,
      });
      writeFileSync(path.join(dir, "junk.txt"), "x\n");
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-dirty", { worktree: dir })
      );
      expect(readFileSync(path.join(dir, ".env"), "utf-8")).toBe("SECRET=1\n");
      expect(ternLog()).toStrictEqual([
        "ls --json",
        "process 1 --json",
        "ls --json",
        "process 1 --json",
      ]);
    });

    it("removes, without --force, ignored files that are easy to rebuild", async () => {
      await ignoreGlobally("node_modules", ".DS_Store");
      const dir = await addFeature();
      mkdirSync(path.join(dir, "node_modules"));
      writeFileSync(path.join(dir, "node_modules", "x.js"), "x\n");
      writeFileSync(path.join(dir, ".DS_Store"), "x\n");
      await expect(run([dir])).resolves.toMatchObject({ removed: dir });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("deletes ignored files that are hard to rebuild with --force", async () => {
      await ignoreGlobally(".env");
      const dir = await addFeature();
      writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
      await expect(run([dir, "--force"])).resolves.toMatchObject({
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
    });
  });

  describe("with submodules", () => {
    beforeAll(prepareSubmoduleRepo);

    beforeEach(async () => {
      repo = await submoduleRepo();
    });

    it("removes, without --force, ignored files inside a submodule that are easy to rebuild", async () => {
      await ignoreGlobally("node_modules");
      const dir = await subWorktree(repo);
      mkdirSync(path.join(dir, "sub", "node_modules"));
      writeFileSync(path.join(dir, "sub", "node_modules", "x.js"), "x\n");
      await expect(run([dir])).resolves.toMatchObject({
        branch: "feature/s",
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("removes a copy of an ignored file of the submodule in the main checkout", async () => {
      await ignoreGlobally(".env.local");
      const dir = await subWorktree(repo);
      mkdirSync(path.join(repo.dir, "sub"), { recursive: true });
      writeFileSync(path.join(repo.dir, "sub", ".env.local"), "SECRET=1\n");
      writeFileSync(path.join(dir, "sub", ".env.local"), "SECRET=2\n");
      await expect(run([dir])).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: { files: ["!! sub/.env.local"] },
      });
      writeFileSync(path.join(dir, "sub", ".env.local"), "SECRET=1\n");
      await expect(run([dir])).resolves.toMatchObject({
        branch: "feature/s",
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
      expect(
        readFileSync(path.join(repo.dir, "sub", ".env.local"), "utf-8")
      ).toBe("SECRET=1\n");
    });

    it("removes a clean worktree without --force", async () => {
      const dir = await subWorktree(repo);
      await expect(run([dir])).resolves.toMatchObject({
        branch: "feature/s",
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("keeps a worktree whose submodule holds a commit that no remote has", async () => {
      setTeardown("worktree");
      const dir = await subWorktree(repo);
      const sub = path.join(dir, "sub");
      await git(sub, "switch", "--quiet", "-c", "local-work");
      await git(sub, "commit", "--quiet", "--allow-empty", "-m", "local only");
      const commit = await git(sub, "rev-parse", "--short", "HEAD");
      await git(dir, "commit", "--quiet", "-am", "bump sub");
      const log = await logGitCalls();
      await expect(run([dir])).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: { existing: dir, files: [`sub: unpushed ${commit.trim()}`] },
        message: `${dir} has work that removing it would lose`,
      });
      expect(readLog(log).join("\n")).not.toMatch(/remove --force/u);
      await expect(
        git(sub, "rev-parse", "--short", "local-work")
      ).resolves.toBe(commit);
    });

    it("reports git refusing the forced removal of a clean worktree", async () => {
      const dir = await subWorktree(repo);
      const sub = path.join(dir, "sub");
      chmodSync(sub, 0o555);

      try {
        const failure = run([dir]);
        await expect(failure).rejects.toMatchObject({ code: "git_failed" });
        await expect(failure).rejects.toThrow(/failed to delete/u);
      } finally {
        chmodSync(sub, 0o755);
      }
    });
  });
});
