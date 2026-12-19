import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  ALLOW_FILE_PROTOCOL,
  git,
  nestedSubmodules,
  prepareNestedSubmodules,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { rejection } from "@/core/proc/test/proc.test-utils.ts";
import { linkedWorktree } from "@/worktree/test/work-to-lose-submodules.test-utils.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

describe("work to lose with submodules", () => {
  beforeAll(prepareNestedSubmodules);

  beforeEach(() => {
    useSandbox();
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
});
