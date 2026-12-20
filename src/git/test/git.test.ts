import path from "node:path";

import {
  git,
  prepareRepos,
  tempDir,
  tmpRepo,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  commitIfAny,
  fetchOrigin,
  gitMust,
  gitRun,
  gitSucceeds,
  isAncestor,
} from "@/git/git.ts";

const trackingRefs = async (dir: string) =>
  await git(
    dir,
    "for-each-ref",
    "--format=%(refname)",
    "refs/remotes/origin/gone"
  );

describe("git helpers", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  describe(gitRun, () => {
    it("runs git in the directory and gives its status and output", async () => {
      const repo = await tmpRepo();
      await expect(
        gitRun(repo.dir, "branch", "--show-current")
      ).resolves.toStrictEqual({ status: 0, stderr: "", stdout: "main\n" });
      await expect(
        gitRun(tempDir("plain"), "rev-parse", "--git-dir")
      ).resolves.toMatchObject({ status: 128 });
    });
  });

  describe(gitMust, () => {
    it("gives the output of git and raises git_failed when git fails", async () => {
      const repo = await tmpRepo();
      await expect(gitMust(repo.dir, "branch", "--show-current")).resolves.toBe(
        "main\n"
      );
      await expect(
        gitMust(tempDir("plain"), "rev-parse", "--git-dir")
      ).rejects.toMatchObject({ code: "git_failed" });
    });
  });

  describe(gitSucceeds, () => {
    it("tells if git exits with status 0", async () => {
      const repo = await tmpRepo();
      await expect(
        gitSucceeds(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/main"
        )
      ).resolves.toBeTruthy();
      await expect(
        gitSucceeds(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/missing"
        )
      ).resolves.toBeFalsy();
    });
  });

  describe(isAncestor, () => {
    it("tells if a commit is an ancestor of another commit", async () => {
      const repo = await tmpRepo();
      await git(repo.dir, "switch", "--quiet", "-c", "work");
      await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "work");
      await expect(isAncestor(repo.dir, "main", "work")).resolves.toBeTruthy();
      await expect(isAncestor(repo.dir, "work", "main")).resolves.toBeFalsy();
    });
  });

  describe(fetchOrigin, () => {
    it("fetches, and prunes the deleted branches of origin only when asked", async () => {
      const repo = await tmpRepo();
      await repo.pushBranch("gone");
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(repo.origin, "branch", "--quiet", "-D", "gone");
      await expect(fetchOrigin(repo.dir, false)).resolves.toBeNull();
      await expect(trackingRefs(repo.dir)).resolves.toBe(
        "refs/remotes/origin/gone\n"
      );
      await expect(fetchOrigin(repo.dir, true)).resolves.toBeNull();
      await expect(trackingRefs(repo.dir)).resolves.toBe("");
    });

    it.each([true, false])(
      "gives a warning when the fetch fails with prune %j",
      async (prune) => {
        const repo = await tmpRepo();
        await git(
          repo.dir,
          "remote",
          "set-url",
          "origin",
          path.join(tempDir("missing"), "nope.git")
        );
        await expect(fetchOrigin(repo.dir, prune)).resolves.toMatch(
          /^fetch failed: .+/u
        );
      }
    );
  });
});

describe("git reads of commits", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  describe(commitIfAny, () => {
    it("gives the commit of a ref, and null for a ref that names no commit", async () => {
      const repo = await tmpRepo();
      const head = await git(repo.dir, "rev-parse", "HEAD");
      await expect(
        Promise.all([
          commitIfAny(repo.dir, "refs/heads/main"),
          commitIfAny(repo.dir, "refs/heads/none"),
        ])
      ).resolves.toStrictEqual([head.trim(), null]);
    });
  });
});
