import { existsSync } from "node:fs";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
  commitOf,
  runCreate,
  setUpCreate,
  worktreePaths,
} from "@test/create.test-utils.ts";
import type { CreateSetup } from "@test/create.test-utils.ts";
import {
  contract,
  git,
  headName,
  managedPath,
  prepareRepos,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

let setup: CreateSetup;

describe("tern-wt create --branch", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
  });

  it("gives a local branch a linked worktree at <root>/<repo>/<slug>", async () => {
    const { repo } = setup;
    await git(repo.dir, "branch", "feature/local");
    await expect(
      runCreate("--repo", repo.dir, "--branch", "feature/local", "--no-tab")
    ).resolves.toStrictEqual(
      succeeded(
        contract("create-created", {
          branch: "feature/local",
          repo: repo.dir,
          worktree: managedPath("feature-local"),
        })
      )
    );
    await expect(headName(managedPath("feature-local"))).resolves.toBe(
      "feature/local"
    );
  });

  it("gives a branch that is only on origin a worktree that tracks it", async () => {
    const { repo } = setup;
    await expect(
      runCreate("--repo", repo.dir, "--branch", "feature/x", "--no-tab")
    ).resolves.toStrictEqual(
      succeeded(
        contract("create-created", {
          branch: "feature/x",
          repo: repo.dir,
          worktree: managedPath("feature-x"),
        })
      )
    );
    await expect(
      git(
        managedPath("feature-x"),
        "rev-parse",
        "--abbrev-ref",
        "feature/x@{upstream}"
      )
    ).resolves.toBe("origin/feature/x\n");
  });

  it("gives status reused on a second run, also from a folder in the worktree", async () => {
    const { repo } = setup;
    await runCreate("--repo", repo.dir, "--branch", "feature/x", "--no-tab");
    await expect(
      runCreate(
        "--repo",
        managedPath("feature-x"),
        "--branch",
        "feature/x",
        "--no-tab"
      )
    ).resolves.toMatchObject(
      succeeded({
        owner: "tern",
        path: managedPath("feature-x"),
        status: "reused",
        warnings: [],
      })
    );
  });

  it("makes a --new branch from origin/<default>", async () => {
    const { repo } = setup;
    await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "local");
    await expect(
      runCreate(
        "--repo",
        repo.dir,
        "--branch",
        "feature/y",
        "--new",
        "--no-tab"
      )
    ).resolves.toMatchObject(
      succeeded({ branch: "feature/y", kind: "linked", status: "created" })
    );
    await expect(headName(managedPath("feature-y"))).resolves.toBe("feature/y");
    await expect(commitOf(managedPath("feature-y"), "HEAD")).resolves.toBe(
      await commitOf(repo.dir, "origin/main")
    );
  });

  it.each(["feature/x", "main"])(
    "fails with bad_args for --new on the branch %s that exists",
    async (branch) => {
      const { repo } = setup;
      await expect(
        runCreate("--repo", repo.dir, "--branch", branch, "--new", "--no-tab")
      ).resolves.toStrictEqual(
        failed("bad_args", `branch ${branch} already exists`)
      );
      await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([repo.dir]);
    }
  );

  it("fails with bad_args for a missing branch without --new, and adds no worktree", async () => {
    const { repo } = setup;
    await expect(
      runCreate("--repo", repo.dir, "--branch", "nope", "--no-tab")
    ).resolves.toStrictEqual(
      failed("bad_args", "no branch nope; pass --new to create it")
    );
    expect(existsSync(managedPath("nope"))).toBeFalsy();
    await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([repo.dir]);
  });
});
