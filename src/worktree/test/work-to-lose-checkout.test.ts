import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  nestedSubmodules,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { rejection } from "@/core/test/proc.test-utils.ts";
import { gitSucceeds } from "@/git/git.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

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
