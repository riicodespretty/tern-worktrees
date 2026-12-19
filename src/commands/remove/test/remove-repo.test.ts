import {
  git,
  managedPath,
  prepareRepos,
  tmpRepo,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/remove/remove.ts";

describe("remove command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    useSandbox();
    await tmpRepo("aoyama", "feature/x");
    writeTernLs({ work: [] });
  });

  describe("repo", () => {
    it("gives the main checkout of the removed worktree as repo, not the repository of the cwd", async () => {
      const other = await tmpRepo("kanda");
      const dir = managedPath("detached", "kanda");
      await git(
        other.dir,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        dir,
        "main"
      );
      await expect(run([dir, "--keep-tab"])).resolves.toStrictEqual({
        branch: null,
        branchDeleted: false,
        branchKept: null,
        closedBlocks: [],
        removed: dir,
        repo: other.dir,
        warnings: [],
      });
    });
  });
});
