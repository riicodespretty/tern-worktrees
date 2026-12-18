import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  FIXTURE_BIN,
  git,
  gitShim,
  tempDir,
  tmpRepo,
  useOvnfs,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { CliError } from "@/core/proc.ts";
import { rejection } from "@/core/test/proc.test-utils.ts";
import { finishLeft, openCheckoutThen } from "@/ovnfs/checkout-place.ts";
import { listCheckouts, openCheckout } from "@/ovnfs/ovnfs.ts";

const FAKE_OVNFS = path.join(FIXTURE_BIN, "ovnfs");

/**
 * Finishes the one checkout of the fake ovnfs, as a left checkout of `main`, on `branch` from `start`, with a branch step that does nothing. Gives the warnings.
 *
 * @param main - The folder of the main checkout.
 * @param branch - The branch that the left checkout gets.
 * @param start - The ref that the branch starts from.
 * @returns The warnings of `finishLeft`.
 */
const finishLeftCheckout = async (
  main: string,
  branch: string,
  start: string
): Promise<string[]> => {
  const [left] = await listCheckouts(FAKE_OVNFS);

  return await finishLeft(
    main,
    left.path,
    { branch, start, isNew: false, ownFetch: false },
    async () => {}
  );
};

/** A branch step that fails with `gh_failed` and the field `path`. */
const failingStep = async (): Promise<void> => {
  await Promise.reject(
    new CliError("gh_failed", "no pull request", { path: "/p" })
  );
};

describe("checkout place", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(finishLeft, () => {
    it("refuses to move the remote-tracking ref of the checkout off a commit that only that ref holds while origin cannot be read, and tells the user to push that commit", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await repo.pushBranch("feature/x");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-x",
        "HEAD"
      );

      await git(
        dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "only in a remote-tracking ref"
      );
      const only = await git(dir, "rev-parse", "HEAD");
      await git(
        dir,
        "update-ref",
        "refs/remotes/origin/feature/x",
        only.trim()
      );
      await git(dir, "switch", "--quiet", "--detach", "origin/main");
      await git(
        dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("gone"), "origin.git")
      );

      const error = await rejection(
        finishLeftCheckout(repo.dir, "feature/x", "origin/feature/x")
      );

      const hint = `; refs/remotes/origin/feature/x of the checkout holds ${only.trim()}, which refs/remotes/origin/feature/x of the main checkout does not hold: push that commit, then remove ${dir}`;
      expect(error.code).toBe("git_failed");
      expect(error.message.slice(-hint.length)).toBe(hint);
      expect(error.message.slice(0, -hint.length)).toContain("[rejected]");
      await expect(
        git(dir, "rev-parse", "refs/remotes/origin/feature/x")
      ).resolves.toBe(only);
    });

    it("refuses to move a remote-tracking ref of a remote other than origin off a commit that only that ref holds, also when origin can be read", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await repo.pushBranch("feature/x");
      await git(repo.dir, "remote", "add", "upstream", repo.origin);
      await git(repo.dir, "fetch", "--quiet", "upstream");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-x",
        "HEAD"
      );

      const ref = "refs/remotes/upstream/feature/x";

      const printed = await git(
        dir,
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        ref,
        "-m",
        "only in a remote-tracking ref of upstream"
      );

      const only = printed.trim();
      await git(dir, "update-ref", ref, only);

      const error = await rejection(
        finishLeftCheckout(repo.dir, "feature/x", "upstream/feature/x")
      );

      const hint = `; ${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${dir}`;
      expect(error.code).toBe("git_failed");
      expect(error.message.slice(-hint.length)).toBe(hint);
      await expect(git(dir, "rev-parse", ref)).resolves.toBe(`${only}\n`);
    });

    it("moves the remote-tracking ref of origin in the checkout back to the commit of the main checkout when the fetch of the checkout got a newer commit", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await repo.pushBranch("feature/x");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-x",
        "HEAD"
      );

      const start = await git(
        repo.dir,
        "rev-parse",
        "refs/remotes/origin/feature/x"
      );

      const teammate = path.join(tempDir("teammate"), "clone");
      await git(
        path.dirname(teammate),
        "clone",
        "--quiet",
        "--branch",
        "feature/x",
        repo.origin,
        teammate
      );
      await git(
        teammate,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "pushed by a teammate"
      );
      await git(teammate, "push", "--quiet", "origin", "feature/x");
      const newer = await git(teammate, "rev-parse", "HEAD");
      await expect(
        finishLeftCheckout(repo.dir, "feature/x", "origin/feature/x")
      ).resolves.toStrictEqual([]);
      await expect(
        git(dir, "rev-parse", "refs/remotes/origin/feature/x")
      ).resolves.toBe(start);
      await expect(
        git(repo.origin, "rev-parse", "refs/heads/feature/x")
      ).resolves.toBe(newer);
    });

    it.each([
      ["holds the ref of the main checkout", "feature/x"],
      ["has no copy of the ref", "feature/n"],
    ])(
      "keeps the git error of a failed copy of the start ref as it is when the checkout %s",
      async (_name, branch) => {
        useOvnfs();
        const repo = await tmpRepo("aoyama");
        await repo.pushBranch("feature/x");

        const dir = await openCheckout(
          FAKE_OVNFS,
          repo.dir,
          "aoyama-feature-x",
          "HEAD"
        );

        await repo.pushBranch("feature/n");
        await gitShim(
          'if [ "$3" = "fetch" ]; then echo "fatal: no fetch" >&2; exit 1; fi'
        );
        await expect(
          finishLeftCheckout(repo.dir, branch, `origin/${branch}`)
        ).rejects.toMatchObject({
          code: "git_failed",
          message: "fatal: no fetch",
        });
        expect(existsSync(dir)).toBeTruthy();
      }
    );

    it("sets the local branch of the checkout to the local branch of the main checkout, also when the two are apart", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await git(repo.dir, "branch", "feature/l");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-l",
        "HEAD"
      );

      await git(dir, "switch", "--quiet", "feature/l");
      await git(
        dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "pushed elsewhere"
      );
      await git(dir, "push", "--quiet", "origin", "HEAD:refs/heads/backup");
      await git(dir, "switch", "--quiet", "--detach");
      await git(repo.dir, "switch", "--quiet", "feature/l");
      await git(
        repo.dir,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "main work"
      );
      await git(repo.dir, "switch", "--quiet", "main");
      await expect(
        finishLeftCheckout(repo.dir, "feature/l", "feature/l")
      ).resolves.toStrictEqual([]);
      await expect(git(dir, "rev-parse", "HEAD")).resolves.toBe(
        await git(repo.dir, "rev-parse", "refs/heads/feature/l")
      );
    });

    it("finishes a left checkout while the main checkout has a stash entry", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await repo.pushBranch("feature/x");
      writeFileSync(
        path.join(repo.dir, "README.md"),
        "stashed in the main checkout\n"
      );
      await git(repo.dir, "stash", "push", "--quiet");
      await openCheckout(FAKE_OVNFS, repo.dir, "aoyama-feature-x", "HEAD");
      await expect(
        finishLeftCheckout(repo.dir, "feature/x", "origin/feature/x")
      ).resolves.toStrictEqual([]);
    });

    it("finishes a left checkout of a repository with no origin after the main checkout commits on", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await git(repo.dir, "remote", "remove", "origin");
      await openCheckout(FAKE_OVNFS, repo.dir, "aoyama-feature-x", "HEAD");
      await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "later");
      await expect(
        finishLeftCheckout(repo.dir, "feature/x", "main")
      ).resolves.toStrictEqual([]);
    });

    it("moves the remote-tracking ref of the checkout off a commit that the main checkout holds, after a force push of the branch", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");
      await repo.pushBranch("feature/x");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-x",
        "HEAD"
      );

      const rebased = await git(
        repo.dir,
        "commit-tree",
        "HEAD^{tree}",
        "-m",
        "rebased"
      );

      await git(
        repo.dir,
        "push",
        "--quiet",
        "--force",
        "origin",
        `${rebased.trim()}:refs/heads/feature/x`
      );
      await git(repo.dir, "fetch", "--quiet", "origin");
      await expect(
        finishLeftCheckout(repo.dir, "feature/x", "origin/feature/x")
      ).resolves.toStrictEqual([]);
      await expect(
        git(dir, "rev-parse", "refs/remotes/origin/feature/x")
      ).resolves.toBe(rebased);
    });

    it("runs only the branch step for a branch step that gets its own commits, and gives no warning", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-pr-7",
        "HEAD"
      );

      const ran: string[] = [];

      const step = async (at: string): Promise<void> => {
        ran.push(at);
        await git(at, "switch", "--quiet", "-c", "pr-7");
      };

      await expect(
        finishLeft(
          repo.dir,
          dir,
          {
            branch: "pr-7",
            isNew: false,
            ownFetch: true,
            start: "no-such-ref",
          },
          step
        )
      ).resolves.toStrictEqual([]);
      expect(ran).toStrictEqual([dir]);
    });
  });

  describe(openCheckoutThen, () => {
    it("keeps the code and the fields of a failed step, and names the recovery of a checkout that it could not remove", async () => {
      const mount = useOvnfs();
      vi.stubEnv("FAKE_OVNFS_FAIL", "rm");
      const repo = await tmpRepo("aoyama");
      await expect(
        openCheckoutThen(
          FAKE_OVNFS,
          repo.dir,
          "aoyama-feature-x",
          "HEAD",
          failingStep
        )
      ).rejects.toMatchObject({
        code: "gh_failed",
        extra: { path: "/p" },
        message: `no pull request; checkout aoyama-feature-x not removed: fake ovnfs: rm failed; run create again to finish it, or remove ${path.join(mount, "aoyama-feature-x")}`,
      });
    });

    it.each([
      ["removes the checkout", ""],
      ["cannot remove the checkout", "rm"],
    ])(
      "throws an error of the step that is not a CliError as it is when it %s",
      async (_name, fail) => {
        const mount = useOvnfs();
        vi.stubEnv("FAKE_OVNFS_FAIL", fail);
        const repo = await tmpRepo("aoyama");
        const thrown = new Error("step broke");

        const step = async (): Promise<void> => {
          await Promise.reject(thrown);
        };

        await expect(
          openCheckoutThen(
            FAKE_OVNFS,
            repo.dir,
            "aoyama-feature-x",
            "HEAD",
            step
          )
        ).rejects.toBe(thrown);
        expect(existsSync(path.join(mount, "aoyama-feature-x"))).toBe(
          fail === "rm"
        );
      }
    );
  });
});
