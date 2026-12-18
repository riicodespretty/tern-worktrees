import { existsSync } from "node:fs";
import path from "node:path";

import {
  ghFixture,
  ghLog,
  ghPrView,
  git,
  gitShim,
  headName,
  tempDir,
  useGithubOrigin,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import {
  commit,
  leaveCheckout,
  setUpCheckout,
  upstream,
} from "@/commands/create/test/create-checkout.test-utils.ts";
import type { CreateResult } from "@/commands/create/types.ts";
import { rejection } from "@/core/test/proc.test-utils.ts";

let repo: RepoFixture;

/**
 * Makes a new commit on `base` for the branch `branch` in a second clone of `origin`, as a teammate does, and gives the path of that clone.
 *
 * @param branch - The branch that gets the new commit.
 * @param base - The origin branch that the new commit starts on.
 * @returns The path of the second clone.
 */
const commitElsewhere = async (
  branch: string,
  base: string
): Promise<string> => {
  const other = path.join(tempDir("teammate"), "clone");
  await git(path.dirname(other), "clone", "--quiet", repo.origin, other);
  await git(other, "switch", "--quiet", "-C", branch, `origin/${base}`);
  await git(other, "commit", "--quiet", "--allow-empty", "-m", "teammate");

  return other;
};

/**
 * Pushes a new commit on `base` to the branch `branch` of `origin` from a second clone, as a teammate does.
 *
 * @param branch - The branch of `origin` that gets the new commit.
 * @param base - The origin branch that the new commit starts on, `main` by default.
 */
const pushFromElsewhere = async (
  branch: string,
  base = "main"
): Promise<void> => {
  const other = await commitElsewhere(branch, base);
  await git(
    other,
    "push",
    "--quiet",
    "origin",
    `${branch}:refs/heads/${branch}`
  );
};

/**
 * Runs `create` for `branch` with no tab, then detaches the checkout it gave, as a user can do. Gives the path of the checkout.
 *
 * @param branch - The branch that `create` makes the checkout for.
 * @returns The path of the detached checkout.
 */
const createThenDetach = async (branch: string): Promise<string> => {
  // SAFETY: without --suggest, run gives a CreateResult.
  const made = (await run([
    "--repo",
    repo.dir,
    "--branch",
    branch,
    "--no-tab",
  ])) as CreateResult;

  await git(made.path, "switch", "--quiet", "--detach");

  return made.path;
};

describe("create command with ovnfs", () => {
  beforeEach(async () => {
    ({ repo } = await setUpCheckout());
  });

  describe("the start of a checkout that an earlier create left", () => {
    it("tells the user to push a commit that only the remote-tracking start ref of the left checkout holds while its origin cannot be read, then to remove the checkout", async () => {
      const [dir, ref] = [
        await leaveCheckout("feature-x"),
        "refs/remotes/origin/feature/x",
      ];

      const printed = await git(
        dir,
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        ref,
        "-m",
        "only in the checkout"
      );

      const only = printed.trim();
      await git(dir, "update-ref", ref, only);
      await git(
        dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("gone"), "origin.git")
      );

      const error = await rejection(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      );

      expect(error.code).toBe("git_failed");
      await expect(commit(dir, ref)).resolves.toBe(only);
      const [gitText, ...hint] = error.message.split("; ");
      expect(gitText).toMatch(
        /^From .*\n ! \[rejected\] .*\(non-fast-forward\)$/u
      );
      expect(hint).toStrictEqual([
        `${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${dir}`,
      ]);
    });

    it("keeps a commit that only a remote-tracking start ref of the left checkout holds when the fetch of its origin does not write that ref", async () => {
      const [dir, ref] = [
        await leaveCheckout("feature-x"),
        "refs/remotes/origin/feature/x",
      ];

      const printed = await git(
        dir,
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        ref,
        "-m",
        "only in the checkout"
      );

      const only = printed.trim();
      await git(dir, "update-ref", ref, only);
      await git(
        dir,
        "config",
        "remote.origin.fetch",
        "+refs/heads/main:refs/remotes/origin/main"
      );

      const error = await rejection(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      );

      expect(error.code).toBe("git_failed");
      expect(error.message.split("; ").slice(1)).toStrictEqual([
        `${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${dir}`,
      ]);
      await expect(commit(dir, ref)).resolves.toBe(only);
    });

    it("finishes at the start of the main checkout when the fetch of the origin of the left checkout writes only the start ref and the default branch, and gets a newer commit", async () => {
      const dir = await leaveCheckout("feature-x");
      await git(
        dir,
        "config",
        "remote.origin.fetch",
        "+refs/heads/main:refs/remotes/origin/main"
      );
      await git(
        dir,
        "config",
        "--add",
        "remote.origin.fetch",
        "+refs/heads/feature/x:refs/remotes/origin/feature/x"
      );
      const start = await commit(repo.dir, "origin/feature/x");
      await pushFromElsewhere("feature/x", "feature/x");
      await gitShim(
        `if [ "$2 $3 $4" = '${repo.dir} fetch --prune' ]; then echo 'fatal: offline' >&2; exit 1; fi`
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(commit(dir, "HEAD")).resolves.toBe(start);
    });

    it("finishes at the start of the main checkout, with no push hint, when origin moves the branch between the fetch of the main checkout and the fetch of the checkout", async () => {
      const dir = await leaveCheckout("feature-x");
      const other = await commitElsewhere("feature/x", "feature/x");
      const pushed = path.join(tempDir("moved"), "pushed");
      await gitShim(
        `case "$2 $3 $4" in */aoyama-feature-x' fetch --prune') [ -e '${pushed}' ] || { : >'${pushed}'; git -C '${other}' push --quiet origin 'feature/x:refs/heads/feature/x'; } ;; esac`
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created", warnings: [] });
      expect(existsSync(pushed)).toBeTruthy();
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(commit(dir, "HEAD")).resolves.toBe(
        await commit(repo.dir, "origin/feature/x")
      );
      await expect(commit(repo.origin, "refs/heads/feature/x")).resolves.toBe(
        await commit(other, "HEAD")
      );
    });

    it("finishes at the start of the main checkout, with no push hint, when the fetch of the main checkout fails and the fetch of the checkout gets a newer commit", async () => {
      const dir = await leaveCheckout("feature-x");
      const start = await commit(repo.dir, "origin/feature/x");
      await pushFromElsewhere("feature/x", "feature/x");
      await gitShim(
        `if [ "$2 $3 $4" = '${repo.dir} fetch --prune' ]; then echo 'fatal: offline' >&2; exit 1; fi`
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(commit(dir, "HEAD")).resolves.toBe(start);
      await expect(commit(repo.dir, "origin/feature/x")).resolves.toBe(start);
    });

    it("finishes at the origin branch that create fetched, not at the older copy in the checkout", async () => {
      const dir = await leaveCheckout("feature-x");
      await pushFromElsewhere("feature/x", "feature/x");
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(commit(dir, "HEAD")).resolves.toBe(
        await commit(repo.dir, "origin/feature/x")
      );
    });

    it("finishes a branch that origin got after the checkout was left", async () => {
      const dir = await leaveCheckout("feature-z");
      await pushFromElsewhere("feature/z");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/z", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      await expect(commit(dir, "HEAD")).resolves.toBe(
        await commit(repo.dir, "origin/feature/z")
      );
    });

    it("starts a --new branch at the origin default branch that create fetched", async () => {
      const dir = await leaveCheckout("feature-y");
      await pushFromElsewhere("main");
      await run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/y",
        "--new",
        "--no-tab",
      ]);
      await expect(commit(dir, "HEAD")).resolves.toBe(
        await commit(repo.dir, "origin/main")
      );
    });

    it("finishes at the tip of the local branch of the main checkout, also when it moved after the checkout was left", async () => {
      await git(repo.dir, "branch", "feature/l", "origin/main");
      const dir = await leaveCheckout("feature-l");
      await git(
        repo.dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "local work"
      );
      await git(repo.dir, "branch", "--force", "feature/l", "HEAD");
      await git(repo.dir, "reset", "--quiet", "--hard", "HEAD~1");
      await run(["--repo", repo.dir, "--branch", "feature/l", "--no-tab"]);
      await expect(headName(dir)).resolves.toBe("feature/l");
      await expect(commit(dir, "HEAD")).resolves.toBe(
        await commit(repo.dir, "refs/heads/feature/l")
      );
    });

    it("switches a detached checkout to its own branch of the name, and fast-forwards it to the fetched origin branch", async () => {
      const dir = await createThenDetach("feature/x");
      await pushFromElsewhere("feature/x", "feature/x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created", warnings: [] });
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(commit(dir, "HEAD")).resolves.toBe(
        await commit(repo.dir, "origin/feature/x")
      );
    });

    it("keeps its own branch of the name as it is, with a warning, when that branch and the start each have commits that the other lacks", async () => {
      const dir = await createThenDetach("feature/x");
      await git(dir, "switch", "--quiet", "feature/x");
      await git(
        dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "pushed elsewhere"
      );
      await git(dir, "push", "--quiet", "origin", "HEAD:refs/heads/backup");
      const tip = await commit(dir, "HEAD");
      await git(dir, "switch", "--quiet", "--detach");
      await pushFromElsewhere("feature/x", "feature/x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        path: dir,
        status: "created",
        warnings: [
          `branch feature/x not moved to origin/feature/x: its tip ${tip} has commits that origin/feature/x does not hold`,
        ],
      });
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(commit(dir, "HEAD")).resolves.toBe(tip);
    });

    it("runs gh pr checkout for a fork pull request, also when the checkout has its pr branch", async () => {
      const dir = await leaveCheckout("pr-7");
      await git(dir, "switch", "--quiet", "-c", "pr-7");
      await git(dir, "switch", "--quiet", "--detach");
      await useGithubOrigin();
      ghPrView("feature/x", { fork: true });
      ghFixture(["pr", "checkout", "7", "--branch", "pr-7"], "");
      await expect(
        run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      expect(
        ghLog().filter((line) => line.startsWith("pr checkout"))
      ).toStrictEqual(["pr checkout 7 --branch pr-7"]);
    });

    it.each([
      ["behind origin/main", false],
      ["with a commit that origin/main lacks", true],
    ])(
      "starts a --new branch at origin/main also when the checkout has a stale local branch of the name %s",
      async (_name, extraCommit) => {
        await git(repo.dir, "config", "branch.autoSetupMerge", "true");
        await git(repo.dir, "branch", "--no-track", "feature/y", "origin/main");

        if (extraCommit) {
          await git(repo.dir, "switch", "--quiet", "feature/y");
          await git(
            repo.dir,
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "stale local work"
          );
          await git(
            repo.dir,
            "push",
            "--quiet",
            "origin",
            "HEAD:refs/heads/backup"
          );
          await git(repo.dir, "switch", "--quiet", "main");
        }

        const dir = await leaveCheckout("feature-y");
        await git(repo.dir, "branch", "-D", "feature/y");
        await expect(
          run([
            "--repo",
            repo.dir,
            "--branch",
            "feature/y",
            "--new",
            "--no-tab",
          ])
        ).resolves.toMatchObject({
          path: dir,
          status: "created",
          warnings: [],
        });
        await expect(headName(dir)).resolves.toBe("feature/y");
        await expect(commit(dir, "HEAD")).resolves.toBe(
          await commit(repo.dir, "origin/main")
        );
        await expect(upstream(dir, "feature/y")).resolves.toBe("origin/main\n");
      }
    );
  });
});
