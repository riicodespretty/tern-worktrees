import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
  addFeature,
  openCheckout,
  runRemove,
  setUpRemoval,
  useCheckouts,
  writeOptions,
} from "@test/remove.test-utils.ts";
import {
  git,
  managedPath,
  ovnfsLog,
  prepareRepos,
  tempDir,
  useOmp,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

let repo: RepoFixture;
let sandbox: Sandbox;

describe("tern-wt remove: arguments and managed paths", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo, sandbox } = await setUpRemoval());
  });

  it.each([[[]], [["a", "b"]]])(
    "fails with bad_args for the arguments %j",
    (args) => {
      expect(runRemove(...args)).toStrictEqual(
        failed("bad_args", "remove needs one <path>")
      );
    }
  );

  it("fails with not_managed for a path outside the worktree root", () => {
    const outside = path.join(tempDir("outside"), "x");
    expect(runRemove(outside)).toStrictEqual(
      failed(
        "not_managed",
        `${outside} is not under ${path.join(sandbox.wtHome, "worktrees")}`
      )
    );
  });

  it("fails with not_managed for a folder below a worktree, also with --force", async () => {
    const dir = await addFeature();
    const inner = path.join(dir, "src");
    mkdirSync(inner);
    expect(runRemove(inner, "--force")).toStrictEqual(
      failed(
        "not_managed",
        `${inner} is not the top directory of a linked worktree of ${repo.dir}`
      )
    );
    expect(existsSync(inner)).toBeTruthy();
  });

  it("fails with not_managed for a main checkout in the worktree root", async () => {
    const clone = managedPath("clone");
    await git(repo.dir, "clone", "--quiet", repo.origin, clone);
    expect(runRemove(clone, "--force")).toStrictEqual(
      failed(
        "not_managed",
        `${clone} is not the top directory of a linked worktree of ${clone}`
      )
    );
    expect(existsSync(clone)).toBeTruthy();
  });

  it("fails with not_managed for an omp worktree", async () => {
    const base = tempDir("omp-wt");
    useOmp({ base, clone: true });
    const dir = path.join(base, "7-abc1234");
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "pr-7",
      dir,
      "origin/main"
    );
    expect(runRemove(dir, "--force")).toStrictEqual(
      failed(
        "not_managed",
        `${dir} is an omp-owned worktree, not ${path.join(base, "aoyama", "<slug>")}`
      )
    );
    expect(existsSync(dir)).toBeTruthy();
  });

  it("fails with not_managed for a checkout that tern-wt does not manage, and runs no ovnfs rm", async () => {
    const mount = await useCheckouts();
    const dir = await openCheckout([], "agent-1");
    expect(runRemove(dir)).toStrictEqual(
      failed("not_managed", `${dir} is not ${mount}/aoyama-<slug>`)
    );
    expect(ovnfsLog().filter((line) => line.startsWith("rm "))).toStrictEqual(
      []
    );
    expect(existsSync(dir)).toBeTruthy();
  });

  it('fails with not_managed for a checkout under "checkout": "linked", and starts no ovnfs process', async () => {
    await useCheckouts();
    const dir = await openCheckout();
    writeOptions({ checkout: "linked" });
    const before = ovnfsLog();
    expect(runRemove(dir)).toStrictEqual(
      failed(
        "not_managed",
        `${dir} is not under ${path.join(sandbox.wtHome, "worktrees")}`
      )
    );
    expect(ovnfsLog()).toStrictEqual(before);
    expect(existsSync(dir)).toBeTruthy();
  });

  it("removes the real worktree for a symbolic link to it", async () => {
    const dir = await addFeature();
    const alias = managedPath("alias");
    symlinkSync(dir, alias);
    expect(runRemove(alias)).toMatchObject(
      succeeded({ branch: "feature/x", removed: dir, repo: repo.dir })
    );
    expect(existsSync(dir)).toBeFalsy();
  });
});
