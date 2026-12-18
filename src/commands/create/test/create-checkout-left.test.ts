import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  gitShim,
  headName,
  ovnfsLog,
  tmpRepo,
  useOvnfsWrapper,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import {
  checkoutPath,
  commit,
  leaveCheckout,
  openWithOvnfs,
  ovnfsNews,
  setUpCheckout,
  upstream,
} from "@/commands/create/test/create-checkout.test-utils.ts";
import { rejection } from "@/core/test/proc.test-utils.ts";
import { gitRun } from "@/git/git.ts";

let repo: RepoFixture;

/**
 * Changes the tracked `README.md` of the checkout at `dir`. Gives its `git status --porcelain` line.
 *
 * @param dir - The path of the checkout to change.
 * @returns The `git status --porcelain` line of the changed file.
 */
const changeTrackedFile = (dir: string): string => {
  writeFileSync(path.join(dir, "README.md"), "draft\n");

  return " M README.md";
};

/**
 * Commits in the checkout at `dir`. Gives the `unpushed <commit>` entry of that commit.
 *
 * @param dir - The path of the checkout to commit in.
 * @returns The `unpushed <commit>` entry of the new commit.
 */
const commitWork = async (dir: string): Promise<string> => {
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", "work");
  const short = await git(dir, "rev-parse", "--short", "HEAD");

  return `unpushed ${short.trim()}`;
};

describe("create command with ovnfs", () => {
  beforeEach(async () => {
    ({ repo } = await setUpCheckout());
  });

  describe("a checkout that an earlier create left", () => {
    it("finishes a detached managed checkout of the name that holds no work to lose, with no new checkout", async () => {
      const dir = await leaveCheckout("feature-x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "checkout",
        owner: "tern",
        path: dir,
        status: "created",
        warnings: [],
      });
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(upstream(dir, "feature/x")).resolves.toBe(
        "origin/feature/x\n"
      );
      expect(ovnfsNews()).toStrictEqual([
        `new ${repo.dir} --name aoyama-feature-x --rev HEAD`,
      ]);
    });

    it.each([
      ["a change to a tracked file", changeTrackedFile],
      [
        "a commit that no branch of the main checkout and no remote branch holds",
        commitWork,
      ],
    ])(
      "refuses to finish a detached checkout with %s, and leaves it as it was",
      async (_name, addWork) => {
        const dir = await leaveCheckout("feature-x");
        const change = await addWork(dir);
        const head = await commit(dir, "HEAD");

        const error = await rejection(
          run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
        );

        expect(error).toMatchObject({
          code: "dirty_worktree",
          message: `${dir} has work that finishing it would lose`,
        });
        expect(error.extra).toStrictEqual({
          changes: [change],
          existing: dir,
          files: [change],
          hardToRebuild: [],
        });
        await expect(commit(dir, "HEAD")).resolves.toBe(head);
        await expect(
          gitRun(dir, "symbolic-ref", "--quiet", "HEAD")
        ).resolves.toMatchObject({ status: 1 });
        expect(ovnfsNews()).toHaveLength(1);
      }
    );

    it("refuses a detached checkout of the name that is not a git checkout or that a different folder holds", async () => {
      const other = await tmpRepo("other");
      await openWithOvnfs(other.dir, "aoyama-feature-x", "HEAD");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-x") },
      });
      useOvnfsWrapper({
        extra: [
          {
            git: false,
            name: "aoyama-feature-y",
            path: checkoutPath("feature-y"),
            source: repo.dir,
          },
        ],
      });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-y") },
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("finishes a detached checkout with a --new branch that gets the upstream of git worktree add -b", async () => {
      await git(repo.dir, "config", "branch.autoSetupMerge", "true");
      const dir = await leaveCheckout("feature-y");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      await expect(headName(dir)).resolves.toBe("feature/y");
      await expect(upstream(dir, "feature/y")).resolves.toBe("origin/main\n");
      await expect(
        gitRun(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/feature/y"
        )
      ).resolves.toMatchObject({ status: 1 });
    });

    it("keeps the checkout when the branch step fails in it", async () => {
      const dir = await leaveCheckout("feature-x");
      await gitShim(
        'if [ "$3" = "switch" ]; then echo "fatal: refused" >&2; exit 1; fi'
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "git_failed",
        message: "fatal: refused",
      });
      expect(existsSync(dir)).toBeTruthy();
      expect(ovnfsLog().filter((line) => line.startsWith("rm "))).toStrictEqual(
        []
      );
    });
  });
});
