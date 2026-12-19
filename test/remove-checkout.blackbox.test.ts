import { existsSync } from "node:fs";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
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
  ovnfsLog,
  prepareRepos,
  ternLog,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const NAME = "aoyama-feature-x";

let repo: RepoFixture;

const branchInMain = async () => {
  await git(
    repo.dir,
    "branch",
    "--quiet",
    "--no-track",
    "feature/x",
    "origin/feature/x"
  );
};

describe("tern-wt remove: checkout teardown", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpRemoval());
    await useCheckouts();
  });

  it("runs ovnfs rm --force <name>, and deletes the branch of the main checkout when the checkout holds its tip", async () => {
    await branchInMain();
    const dir = await openCheckout(["feature/x"]);
    await expect(runRemove(dir)).resolves.toMatchObject(
      succeeded({
        branch: "feature/x",
        branchDeleted: true,
        branchKept: null,
        removed: dir,
        repo: repo.dir,
        warnings: [],
      })
    );
    expect(ovnfsLog()).toContain(`rm --force ${NAME}`);
    expect(existsSync(dir)).toBeFalsy();
    await expect(hasBranch("feature/x")).resolves.toBeFalsy();
  });

  it("keeps the branch with not_deleted and its warning when the main checkout has commits that the checkout does not hold", async () => {
    writeOptions({ teardown: "worktree+branch" });
    await branchInMain();
    const dir = await openCheckout(["feature/x"]);
    await git(repo.dir, "switch", "--quiet", "feature/x");
    await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "later");
    await git(repo.dir, "switch", "--quiet", "main");
    const tip = await git(repo.dir, "rev-parse", "feature/x");
    await expect(runRemove(dir)).resolves.toStrictEqual(
      succeeded(
        contract("remove-checkout-not-held", { repo: repo.dir, worktree: dir })
      )
    );
    expect(existsSync(dir)).toBeFalsy();
    await expect(git(repo.dir, "rev-parse", "feature/x")).resolves.toBe(tip);
  });

  it("gives branchDeleted true for a branch that only the checkout has", async () => {
    const dir = await openCheckout([
      "-c",
      "feature/x",
      "--track",
      "origin/feature/x",
    ]);

    writeTernLs({ work: [repo.dir, dir] });
    await expect(runRemove(dir)).resolves.toStrictEqual(
      succeeded(
        contract("remove-checkout-gone", { repo: repo.dir, worktree: dir })
      )
    );
    expect(existsSync(dir)).toBeFalsy();
    await expect(hasBranch("feature/x")).resolves.toBeFalsy();
  });

  it("fails with ovnfs_failed when ovnfs rm fails, closes no tab and keeps the branch", async () => {
    writeOptions({ teardown: "worktree+branch" });
    await branchInMain();
    const dir = await openCheckout(["feature/x"]);
    writeTernLs({ work: [dir] });
    vi.stubEnv("FAKE_OVNFS_FAIL", "rm");
    await expect(runRemove(dir)).resolves.toStrictEqual(
      failed("ovnfs_failed", "fake ovnfs: rm failed")
    );
    expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
    expect(existsSync(dir)).toBeTruthy();
    await expect(hasBranch("feature/x")).resolves.toBeTruthy();
  });
});
