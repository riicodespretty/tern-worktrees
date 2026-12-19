import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  contract,
  git,
  prepareRepos,
  tempDir,
  tmpRepo,
  useOmp,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/list/list.ts";
import { setUpList } from "@/commands/list/test/list.test-utils.ts";

let repo: RepoFixture;

describe("list command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpList());
  });

  describe("with --all in the omp root", () => {
    let base: string;

    beforeEach(() => {
      base = tempDir("omp-wt");
      useOmp({ base, clone: false });
    });

    it("also lists the omp-owned worktrees at any depth, with a null branch for a detached HEAD", async () => {
      const mine = path.join(base, "aoyama", "feature-x");
      const shallow = path.join(base, "7-abc1234");
      const detached = path.join(base, "9-def5678");
      const deep = path.join(base, "sandbox", "feature-z");
      const deeper = path.join(base, "sandbox", "deep", "feature-w");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "feature/x",
        mine,
        "origin/main"
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "pr-7",
        shallow,
        "origin/main"
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        detached,
        "origin/main"
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "wt/1",
        deep,
        "origin/main"
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "wt/2",
        deeper,
        "origin/main"
      );
      writeFileSync(path.join(deep, "junk.txt"), "x\n");
      await expect(run(["--all"])).resolves.toStrictEqual({
        checkoutRoot: null,
        root: base,
        warnings: [],
        worktrees: [
          {
            branch: "pr-7",
            changed: 0,
            dirty: false,
            kind: "linked",
            owner: "omp",
            path: shallow,
            repo: repo.dir,
          },
          {
            branch: null,
            changed: 0,
            dirty: false,
            kind: "linked",
            owner: "omp",
            path: detached,
            repo: repo.dir,
          },
          {
            branch: "feature/x",
            changed: 0,
            dirty: false,
            kind: "linked",
            owner: "tern",
            path: mine,
            repo: repo.dir,
          },
          {
            branch: "wt/2",
            changed: 0,
            dirty: false,
            kind: "linked",
            owner: "omp",
            path: deeper,
            repo: repo.dir,
          },
          {
            branch: "wt/1",
            changed: 1,
            dirty: true,
            kind: "linked",
            owner: "omp",
            path: deep,
            repo: repo.dir,
          },
        ],
      });
    });

    it("does not look inside a worktree or a main checkout", async () => {
      const outer = path.join(base, "7-abc1234");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "pr-7",
        outer,
        "origin/main"
      );
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "inner",
        path.join(outer, "inner"),
        "origin/main"
      );
      const clone = path.join(base, "clone");
      await git(repo.dir, "clone", "--quiet", repo.origin, clone);
      await git(
        clone,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "nested",
        path.join(clone, "nested"),
        "origin/main"
      );
      await expect(run(["--all"])).resolves.toStrictEqual({
        checkoutRoot: null,
        root: base,
        warnings: [],
        worktrees: [
          {
            branch: "pr-7",
            changed: 1,
            dirty: true,
            kind: "linked",
            owner: "omp",
            path: outer,
            repo: repo.dir,
          },
        ],
      });
    });

    it("lists only the worktrees of --repo", async () => {
      const other = await tmpRepo("maui");
      const mine = path.join(base, "7-abc1234");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "pr-7",
        mine,
        "origin/main"
      );
      await git(
        other.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "pr-8",
        path.join(base, "8-def5678"),
        "origin/main"
      );
      await expect(run(["--all", "--repo", repo.dir])).resolves.toStrictEqual({
        checkoutRoot: null,
        root: base,
        warnings: [],
        worktrees: [
          {
            branch: "pr-7",
            changed: 0,
            dirty: false,
            kind: "linked",
            owner: "omp",
            path: mine,
            repo: repo.dir,
          },
        ],
      });
    });

    it("answers list --all through the CLI main function with the contract fixture", async () => {
      const app = await tmpRepo("app");
      const feat = path.join(base, "app", "feat");
      const omp = path.join(base, "7-abc1234");
      await git(
        app.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "feat",
        feat,
        "origin/main"
      );
      await git(
        app.dir,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        omp,
        "origin/main"
      );

      for (const name of ["a.txt", "b.txt", "c.txt"]) {
        writeFileSync(path.join(feat, name), "x\n");
      }

      await expect(cliJson(["list", "--all"])).resolves.toStrictEqual(
        contract("list-all", { feat, omp, repo: app.dir, root: base })
      );
    });
  });
});
