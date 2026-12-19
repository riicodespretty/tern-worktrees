import path from "node:path";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
  commitOf,
  runCreate,
  setUpCreate,
  worktreePaths,
} from "@test/create.test-utils.ts";
import type { CreateSetup } from "@test/create.test-utils.ts";
import {
  ghFixture,
  ghLog,
  ghPrView,
  git,
  headName,
  managedPath,
  prepareRepos,
  tempDir,
  useGithubOrigin,
  useOmp,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

const VIEW =
  "pr view 7 --repo virtusize/aoyama --json number,headRefName,isCrossRepository";

let setup: CreateSetup;

describe("tern-wt create --pr", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
    await useGithubOrigin();
  });

  it("gives a pull request of the same repository the worktree of its head branch", async () => {
    const { repo } = setup;
    ghPrView();
    await expect(
      runCreate("--repo", repo.dir, "--pr", "7", "--no-tab")
    ).resolves.toMatchObject(
      succeeded({
        branch: "feature/x",
        kind: "linked",
        owner: "tern",
        path: managedPath("feature-x"),
        status: "created",
        warnings: [],
      })
    );
    await expect(headName(managedPath("feature-x"))).resolves.toBe("feature/x");
    expect(ghLog()).toStrictEqual([VIEW]);
  });

  it("gives a fork pull request the branch pr-<n> through gh pr checkout in the new worktree", async () => {
    const { repo } = setup;
    ghPrView("feature/x", { fork: true });
    ghFixture(["pr", "checkout", "7", "--branch", "pr-7"], "");
    await expect(
      runCreate("--repo", repo.dir, "--pr", "7", "--no-tab")
    ).resolves.toMatchObject(
      succeeded({
        branch: "pr-7",
        path: managedPath("pr-7"),
        status: "created",
        warnings: [],
      })
    );
    expect(ghLog()).toStrictEqual([VIEW, "pr checkout 7 --branch pr-7"]);
    await expect(commitOf(managedPath("pr-7"), "HEAD")).resolves.toBe(
      await commitOf(repo.dir, "origin/main")
    );
  });

  it("fails with bad_args after a good fetch when origin does not have the head branch, and adds no worktree", async () => {
    const { repo } = setup;
    ghPrView("feature/gone");
    await expect(
      runCreate("--repo", repo.dir, "--pr", "7", "--no-tab")
    ).resolves.toStrictEqual(
      failed(
        "bad_args",
        "branch feature/gone of pull request 7 is not on origin; it may have been deleted"
      )
    );
    await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([repo.dir]);
  });

  it("fails with git_failed after a failed fetch when the head branch is not local, and adds no worktree", async () => {
    const { repo } = setup;
    await git(repo.origin, "branch", "feature/late", "main");
    await git(
      repo.dir,
      "remote",
      "set-url",
      "origin",
      path.join(tempDir("gone"), "missing.git")
    );
    ghPrView("feature/late");

    const result = await runCreate("--repo", repo.dir, "--pr", "7", "--no-tab");

    expect(result).toStrictEqual(failed("git_failed", result.stderr.trimEnd()));
    expect(result.stderr).toMatch(
      /^no branch feature\/late of pull request 7 locally or on origin; fetch failed: fatal: .*missing\.git.*\n$/su
    );
    await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([repo.dir]);
  });

  it("reuses the omp worktree on pr-<n>", async () => {
    const { repo } = setup;
    const base = tempDir("omp-wt");
    useOmp({ base, clone: false });
    ghPrView();
    const ompCheckout = path.join(base, "7-abc1234");
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "pr-7",
      ompCheckout,
      "origin/feature/x"
    );
    await expect(
      runCreate("--repo", repo.dir, "--pr", "7", "--no-tab")
    ).resolves.toStrictEqual(
      succeeded({
        branch: "pr-7",
        carried: [],
        kind: "linked",
        owner: "omp",
        path: ompCheckout,
        repo: repo.dir,
        setup: null,
        status: "reused",
        tab: null,
        warnings: [],
      })
    );
    await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([
      repo.dir,
      ompCheckout,
    ]);
  });
});
