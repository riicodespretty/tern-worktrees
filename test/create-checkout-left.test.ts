import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import type { CreateResult } from "@/commands/create/types.ts";
import { must } from "@/core/proc.ts";
import { gitRun } from "@/git/git.ts";

import {
  addFakeCheckout,
  FIXTURE_BIN,
  ghFixture,
  ghLog,
  ghPrView,
  git,
  gitShim,
  headName,
  ovnfsLog,
  rejection,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  useOvnfs,
  useOvnfsWrapper,
  useSandbox,
} from "./helpers.ts";
import type { RepoFixture } from "./helpers.ts";

let repo: RepoFixture;
let mount: string;

const checkoutPath = (slug: string): string =>
  path.join(mount, `aoyama-${slug}`);

const ovnfsNews = (): string[] =>
  ovnfsLog().filter((line) => line.startsWith("new "));

const commit = async (dir: string, rev: string): Promise<string> => {
  const out = await git(dir, "rev-parse", rev);

  return out.trim();
};

const upstream = async (
  dir: string,
  branch: string
): Promise<string | null> => {
  const result = await gitRun(
    dir,
    "rev-parse",
    "--abbrev-ref",
    `${branch}@{upstream}`
  );

  return result.status === 0 ? result.stdout : null;
};

/**
 * Opens a checkout with the fake ovnfs directly, as an agent or a different tool can do.
 *
 * @param dir - The folder of the repository that ovnfs opens the checkout from.
 * @param name - The name of the new checkout.
 * @param rev - The revision that the checkout starts at.
 */
const openWithOvnfs = async (
  dir: string,
  name: string,
  rev: string
): Promise<void> => {
  await must(
    [path.join(FIXTURE_BIN, "ovnfs"), "new", dir, "--name", name, "--rev", rev],
    "ovnfs_failed"
  );
};

/**
 * Opens the checkout `aoyama-<slug>` of the main checkout with a detached HEAD, as a `create` that stopped before its branch step keeps it.
 *
 * @param slug - The part of the checkout name after `aoyama-`.
 * @returns The path of the detached checkout.
 */
const leaveCheckout = async (slug: string): Promise<string> => {
  await git(repo.dir, "fetch", "--quiet", "origin");
  const dir = await addFakeCheckout(repo.dir, `aoyama-${slug}`);
  await git(dir, "switch", "--quiet", "--detach");

  return dir;
};

/**
 * Changes the tracked `README.md` of the checkout at `dir`. Gives its `git status --porcelain` line.
 *
 * @param dir - The path of the checkout to change.
 * @returns The `git status --porcelain` line of the changed file.
 */
const changeTrackedFile = (dir: string): string => {
  writeFileSync(path.join(dir, "README.md"), "draft\n");

  return " M README.md";
};

/**
 * Commits in the checkout at `dir`. Gives the `unpushed <commit>` entry of that commit.
 *
 * @param dir - The path of the checkout to commit in.
 * @returns The `unpushed <commit>` entry of the new commit.
 */
const commitWork = async (dir: string): Promise<string> => {
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", "work");
  const short = await git(dir, "rev-parse", "--short", "HEAD");

  return `unpushed ${short.trim()}`;
};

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
    useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
    mount = useOvnfs();
  });

  describe("a checkout that an earlier create left", () => {
    it("finishes a detached managed checkout of the name that holds no work to lose, with no new checkout", async () => {
      const dir = await leaveCheckout("feature-x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "checkout",
        owner: "tern",
        path: dir,
        status: "created",
        warnings: [],
      });
      await expect(headName(dir)).resolves.toBe("feature/x");
      await expect(upstream(dir, "feature/x")).resolves.toBe(
        "origin/feature/x\n"
      );
      expect(ovnfsNews()).toStrictEqual([
        `new ${repo.dir} --name aoyama-feature-x --rev HEAD`,
      ]);
    });

    it.each([
      ["a change to a tracked file", changeTrackedFile],
      [
        "a commit that no branch of the main checkout and no remote branch holds",
        commitWork,
      ],
    ])(
      "refuses to finish a detached checkout with %s, and leaves it as it was",
      async (_name, addWork) => {
        const dir = await leaveCheckout("feature-x");
        const change = await addWork(dir);
        const head = await commit(dir, "HEAD");

        const error = await rejection(
          run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
        );

        expect(error).toMatchObject({
          code: "dirty_worktree",
          message: `${dir} has work that finishing it would lose`,
        });
        expect(error.extra).toStrictEqual({
          changes: [change],
          existing: dir,
          files: [change],
          hardToRebuild: [],
        });
        await expect(commit(dir, "HEAD")).resolves.toBe(head);
        await expect(
          gitRun(dir, "symbolic-ref", "--quiet", "HEAD")
        ).resolves.toMatchObject({ status: 1 });
        expect(ovnfsNews()).toHaveLength(1);
      }
    );

    it("refuses a detached checkout of the name that is not a git checkout or that a different folder holds", async () => {
      const other = await tmpRepo("other");
      await openWithOvnfs(other.dir, "aoyama-feature-x", "HEAD");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-x") },
      });
      useOvnfsWrapper({
        extra: [
          {
            git: false,
            name: "aoyama-feature-y",
            path: checkoutPath("feature-y"),
            source: repo.dir,
          },
        ],
      });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-y") },
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("finishes a detached checkout with a --new branch that gets the upstream of git worktree add -b", async () => {
      await git(repo.dir, "config", "branch.autoSetupMerge", "true");
      const dir = await leaveCheckout("feature-y");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      await expect(headName(dir)).resolves.toBe("feature/y");
      await expect(upstream(dir, "feature/y")).resolves.toBe("origin/main\n");
      await expect(
        gitRun(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/feature/y"
        )
      ).resolves.toMatchObject({ status: 1 });
    });

    it("keeps the checkout when the branch step fails in it", async () => {
      const dir = await leaveCheckout("feature-x");
      await gitShim(
        'if [ "$3" = "switch" ]; then echo "fatal: refused" >&2; exit 1; fi'
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "git_failed",
        message: "fatal: refused",
      });
      expect(existsSync(dir)).toBeTruthy();
      expect(ovnfsLog().filter((line) => line.startsWith("rm "))).toStrictEqual(
        []
      );
    });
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
