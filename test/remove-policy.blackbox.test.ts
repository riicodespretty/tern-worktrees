import { existsSync } from "node:fs";
import path from "node:path";

import { succeeded } from "@test/blackbox.test-utils.ts";
import {
  addFeature,
  addUnmerged,
  hasBranch,
  runRemove,
  setUpRemoval,
  writeOptions,
} from "@test/remove.test-utils.ts";
import {
  contract,
  ghLog,
  git,
  prepareRepos,
  tempDir,
  useGithubOrigin,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

let repo: RepoFixture;

const NOT_MERGED = "kept local branch feature/x: not merged";

describe("tern-wt remove: teardown policy", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpRemoval());
  });

  it("keeps the branch with branchKept policy under the policy worktree", async () => {
    writeOptions({ teardown: "worktree" });
    const dir = await addFeature();
    await expect(runRemove(dir)).resolves.toStrictEqual(
      succeeded(
        contract("remove-kept-policy", { repo: repo.dir, worktree: dir })
      )
    );
    expect(existsSync(dir)).toBeFalsy();
    await expect(hasBranch("feature/x")).resolves.toBeTruthy();
  });

  it("deletes a merged branch under the default policy", async () => {
    const dir = await addFeature();
    await expect(runRemove(dir)).resolves.toStrictEqual(
      succeeded({
        branch: "feature/x",
        branchDeleted: true,
        branchKept: null,
        closedBlocks: [],
        removed: dir,
        repo: repo.dir,
        warnings: [],
      })
    );
    await expect(hasBranch("feature/x")).resolves.toBeFalsy();
  });

  it("keeps a branch that is not merged with branchKept not_merged and the warning first", async () => {
    const dir = await addUnmerged();
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({
        branchDeleted: false,
        branchKept: "not_merged",
        removed: dir,
        warnings: [NOT_MERGED],
      })
    );
    expect(existsSync(dir)).toBeFalsy();
    await expect(hasBranch("feature/x")).resolves.toBeTruthy();
  });

  it("deletes a branch that is not merged under the policy worktree+branch", async () => {
    writeOptions({ teardown: "worktree+branch" });
    const dir = await addUnmerged();
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({ branchDeleted: true, branchKept: null, warnings: [] })
    );
    await expect(hasBranch("feature/x")).resolves.toBeFalsy();
  });

  it("gives branchKept not_deleted and a warning when git refuses the delete", async () => {
    writeOptions({ teardown: "worktree+branch" });
    const dir = await addFeature();
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "--force",
      path.join(tempDir("other"), "wt"),
      "feature/x"
    );
    await expect(runRemove(dir)).resolves.toMatchObject({
      json: {
        branchDeleted: false,
        branchKept: "not_deleted",
        removed: dir,
        warnings: [
          expect.stringMatching(/^branch feature\/x not deleted: error: /u),
        ],
      },
      rest: [""],
      status: 0,
      stderr: "",
    });
    await expect(hasBranch("feature/x")).resolves.toBeTruthy();
  });

  it("keeps the branch with a warning when gh fails", async () => {
    await useGithubOrigin();
    const dir = await addUnmerged();
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [NOT_MERGED, "merged PR check failed: fake gh: no fixture"],
      })
    );
    expect(ghLog()).toHaveLength(1);
    await expect(hasBranch("feature/x")).resolves.toBeTruthy();
  });
});
