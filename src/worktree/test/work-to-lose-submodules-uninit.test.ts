import { chmodSync, rmSync } from "node:fs";
import path from "node:path";

import { prepareTemplate, repoIn } from "@test/git-template.test-utils.ts";
import type { Template } from "@test/git-template.test-utils.ts";
import {
  ALLOW_FILE_PROTOCOL,
  git,
  gitShim,
  ignoreGlobally,
  restoredTemplate,
  useSandbox,
  writeFiles,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { rejection } from "@/cli/test/cli.test-utils.ts";
import { must } from "@/core/proc/proc.ts";
import { git as gitTool } from "@/git/git.ts";
import { guardWorkToLose } from "@/worktree/work-to-lose.ts";

const AS_ROOT = process.getuid?.() === 0;

const uninitializedTemplate = (sub: string) =>
  ({
    build: async (tree, fixtureGit) => {
      const vendor = await repoIn(tree, "vendor");
      const repo = await repoIn(tree, "repo");
      await fixtureGit(
        repo.dir,
        "-c",
        ALLOW_FILE_PROTOCOL,
        "submodule",
        "--quiet",
        "add",
        vendor.origin,
        sub
      );
      await fixtureGit(repo.dir, "commit", "--quiet", "-m", "add vendor");
      await fixtureGit(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        path.join(tree, "feature")
      );
    },
    name: `uninitialized ${sub}`,
  }) satisfies Template;

const UNINITIALIZED_NESTED: Template = {
  build: async (tree, fixtureGit) => {
    const inner = await repoIn(tree, "inner");
    const outer = await repoIn(tree, "outer");
    await fixtureGit(
      outer.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "add",
      inner.dir,
      "inner"
    );
    await fixtureGit(outer.dir, "commit", "--quiet", "-m", "add inner");
    await fixtureGit(outer.dir, "push", "--quiet", "origin", "main");
    const repo = await repoIn(tree, "repo");
    await fixtureGit(
      repo.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "add",
      outer.origin,
      "outer"
    );
    await fixtureGit(
      repo.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "update",
      "--init",
      "--recursive"
    );
    await fixtureGit(repo.dir, "commit", "--quiet", "-m", "add outer");
    const checkout = path.join(tree, "feature");
    await fixtureGit(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "--detach",
      checkout
    );
    await fixtureGit(
      checkout,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "update",
      "--init",
      "outer"
    );
  },
  name: "uninitialized nested",
};

const restoredCheckout = async (template: Template) => {
  const tree = await restoredTemplate(template);

  return {
    checkout: path.join(tree, "feature"),
    main: path.join(tree, "repo", "repo"),
  };
};

const uninitializedSubmodule = async (sub = "vendor") =>
  await restoredCheckout(uninitializedTemplate(sub));

describe("work to lose with submodules", () => {
  beforeAll(async () => {
    await Promise.all(
      [
        uninitializedTemplate("vendor"),
        uninitializedTemplate("lib/vendor"),
        UNINITIALIZED_NESTED,
      ].map(prepareTemplate)
    );
  });

  beforeEach(() => {
    useSandbox();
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
      const { checkout, main } = await restoredCheckout(UNINITIALIZED_NESTED);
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
      await gitTool.run(["-C", checkout, "merge", "--quiet", "main"]);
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
