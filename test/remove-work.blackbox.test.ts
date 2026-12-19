import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
  addFeature,
  hasBranch,
  openCheckout,
  runRemove,
  setUpRemoval,
  useCheckouts,
  writeOptions,
} from "@test/remove.test-utils.ts";
import {
  contract,
  git,
  ignoreGlobally,
  prepareRepos,
  submoduleRepo,
  subWorktree,
  useGithubOrigin,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

let repo: RepoFixture;

const dirtyMessage = (dir: string) =>
  `${dir} has work that removing it would lose`;

describe("tern-wt remove: work to lose", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpRemoval());
  });

  it.each([
    {
      entry: " M README.md",
      name: "a changed file",
      write: (dir: string) => {
        writeFileSync(path.join(dir, "README.md"), "changed\n");
      },
    },
    {
      entry: "?? draft.txt",
      name: "an untracked file",
      write: (dir: string) => {
        writeFileSync(path.join(dir, "draft.txt"), "draft\n");
      },
    },
  ])(
    "fails with dirty_worktree for $name and removes nothing",
    async ({ entry, write }) => {
      const dir = await addFeature();
      write(dir);
      await expect(runRemove(dir)).resolves.toStrictEqual(
        failed("dirty_worktree", dirtyMessage(dir), {
          changes: [entry],
          existing: dir,
          files: [entry],
          hardToRebuild: [],
        })
      );
      expect(existsSync(dir)).toBeTruthy();
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
    }
  );

  it("fails with dirty_worktree for a submodule commit that no remote holds", async () => {
    writeOptions({ teardown: "worktree" });
    const dir = await subWorktree(await submoduleRepo());
    const sub = path.join(dir, "sub");
    await git(sub, "switch", "--quiet", "-c", "local-work");
    await git(sub, "commit", "--quiet", "--allow-empty", "-m", "local only");
    const subHead = await git(sub, "rev-parse", "--short", "HEAD");
    const commit = subHead.trim();
    await git(dir, "commit", "--quiet", "-am", "bump sub");
    await expect(runRemove(dir)).resolves.toMatchObject(
      failed("dirty_worktree", dirtyMessage(dir), {
        existing: dir,
        files: [`sub: unpushed ${commit}`],
      })
    );
    expect(existsSync(sub)).toBeTruthy();
  });

  it("fails with dirty_worktree for a hard-to-rebuild ignored file, and lists its !! entry in hardToRebuild", async () => {
    await ignoreGlobally(".env");
    const dir = await addFeature();
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    writeFileSync(path.join(dir, "junk.txt"), "x\n");
    await expect(runRemove(dir)).resolves.toStrictEqual({
      json: contract("remove-dirty", { worktree: dir }),
      rest: [""],
      status: 1,
      stderr: `${dirtyMessage(dir)}\n`,
    });
    expect(readFileSync(path.join(dir, ".env"), "utf-8")).toBe("SECRET=1\n");
  });

  it("removes a worktree with work to lose under --force", async () => {
    await ignoreGlobally(".env");
    const dir = await addFeature();
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    writeFileSync(path.join(dir, "junk.txt"), "x\n");
    await expect(runRemove(dir, "--force")).resolves.toMatchObject(
      succeeded({ branch: "feature/x", removed: dir })
    );
    expect(existsSync(dir)).toBeFalsy();
  });

  it("removes build output without --force", async () => {
    await ignoreGlobally("node_modules", ".DS_Store", "*.tsbuildinfo");
    const dir = await addFeature();
    mkdirSync(path.join(dir, "node_modules"));
    writeFileSync(path.join(dir, "node_modules", "x.js"), "x\n");
    writeFileSync(path.join(dir, ".DS_Store"), "x\n");
    writeFileSync(path.join(dir, "tsconfig.tsbuildinfo"), "x\n");
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({ removed: dir })
    );
    expect(existsSync(dir)).toBeFalsy();
  });

  it.each([
    { kept: false, owner: "Virtusize/Aoyama" },
    { kept: true, owner: "other/repo" },
  ])(
    "applies the rebuildable segments that the options file lists for $owner",
    async ({ kept, owner }) => {
      writeOptions({
        rebuildable: { [owner]: ["test-results"] },
        teardown: "worktree",
      });
      await ignoreGlobally("test-results");
      const dir = await addFeature();
      mkdirSync(path.join(dir, "test-results"));
      writeFileSync(path.join(dir, "test-results", "r.xml"), "<testsuite/>\n");
      await useGithubOrigin();
      await expect(runRemove(dir)).resolves.toMatchObject(
        kept
          ? failed("dirty_worktree", dirtyMessage(dir), {
              hardToRebuild: ["test-results/r.xml"],
            })
          : succeeded({ removed: dir })
      );
      expect(existsSync(dir)).toBe(kept);
    }
  );

  it("fails with git_failed for a locked worktree", async () => {
    const dir = await addFeature();
    await git(repo.dir, "worktree", "lock", dir);
    const result = await runRemove(dir);
    expect(result).toMatchObject({
      json: {
        error: { code: "git_failed", message: result.stderr.trimEnd() },
      },
      rest: [""],
      status: 1,
    });
    expect(result.stderr).toMatch(/locked/u);
    expect(existsSync(dir)).toBeTruthy();
  });

  it("fails with dirty_worktree for a commit that only the checkout holds, listed as unpushed <commit>", async () => {
    await useCheckouts();

    const dir = await openCheckout([
      "-c",
      "feature/x",
      "--track",
      "origin/feature/x",
    ]);

    await git(dir, "commit", "--quiet", "--allow-empty", "-m", "wip");
    const head = await git(dir, "rev-parse", "--short", "HEAD");
    const commit = head.trim();
    await expect(runRemove(dir)).resolves.toStrictEqual({
      json: contract("remove-checkout-dirty", { commit, worktree: dir }),
      rest: [""],
      status: 1,
      stderr: `${dirtyMessage(dir)}\n`,
    });
    expect(existsSync(dir)).toBeTruthy();
  });

  it("fails with dirty_worktree for a stash entry that only the checkout holds, listed as stash <commit>", async () => {
    await useCheckouts();

    const dir = await openCheckout([
      "-c",
      "feature/x",
      "--track",
      "origin/feature/x",
    ]);

    writeFileSync(path.join(dir, "README.md"), "changed in the checkout\n");
    await git(dir, "stash", "push", "--quiet");
    const stashed = await git(dir, "rev-parse", "--short", "refs/stash");
    const stash = stashed.trim();
    await expect(runRemove(dir)).resolves.toMatchObject(
      failed("dirty_worktree", dirtyMessage(dir), {
        changes: [`stash ${stash}`],
      })
    );
    expect(existsSync(dir)).toBeTruthy();
  });
});
