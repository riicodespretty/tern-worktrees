import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  git,
  logGitCalls,
  ovnfsLog,
  readLog,
  tmpRepo,
  useOvnfs,
  useOvnfsWrapper,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/branches/branches.ts";

let sandbox: Sandbox;
let repo: RepoFixture;

const MAIN_ENTRY = { kind: null, main: true, managed: false, owner: null };

/**
 * The `branches` worktree entry of a managed checkout.
 *
 * @param dir - The folder of the checkout.
 * @param branch - The branch of the checkout, or `null` for a detached HEAD.
 * @returns The worktree entry that `branches` gives for the checkout.
 */
const checkoutEntry = (dir: string, branch: string | null) => ({
  branch,
  kind: "checkout",
  main: false,
  managed: true,
  owner: "tern",
  path: dir,
});

/**
 * Commits on the branch `branch`, made or reset at HEAD, of the checkout at `dir`, with the committer date `date`.
 *
 * @param dir - The folder of the checkout.
 * @param branch - The name of the branch that gets the commit.
 * @param date - The committer date of the commit.
 */
const commitOn = async (
  dir: string,
  branch: string,
  date: string
): Promise<void> => {
  vi.stubEnv("GIT_COMMITTER_DATE", date);
  await git(dir, "switch", "--quiet", "-C", branch);
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", branch);
  vi.stubEnv("GIT_COMMITTER_DATE", undefined);
};

/**
 * Pushes a commit dated `date` to the branch `branch` of `origin`, and goes back to `main`.
 *
 * @param branch - The name of the branch to push to `origin`.
 * @param date - The committer date of the commit.
 */
const pushDatedBranch = async (branch: string, date: string): Promise<void> => {
  await commitOn(repo.dir, branch, date);
  await git(repo.dir, "push", "--quiet", "origin", branch);
  await git(repo.dir, "switch", "--quiet", "main");
};

describe("branches command with ovnfs checkouts", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
  });

  it("lists the managed checkouts after the git worktrees, sorted by path, and leaves out the other checkouts", async () => {
    const detached = await addFakeCheckout(repo.dir, "aoyama-a");
    const onBranch = await addFakeCheckout(repo.dir, "aoyama-b");
    await git(onBranch, "switch", "--quiet", "-c", "feature/b");
    await addFakeCheckout(repo.dir, "fix-1");
    useOvnfsWrapper({
      extra: [
        {
          git: false,
          name: "aoyama-nogit",
          path: path.join(sandbox.ovnfsDir, "mount", "aoyama-nogit"),
          source: repo.dir,
        },
      ],
    });
    const result = await run(["--repo", repo.dir, "--offline"]);
    expect(result.worktrees).toStrictEqual([
      { ...MAIN_ENTRY, branch: "main", path: repo.dir },
      checkoutEntry(detached, null),
      checkoutEntry(onBranch, "feature/b"),
    ]);
  });

  it("adds the branch that only a checkout holds at the date of its HEAD, once, and the unreadable HEAD last", async () => {
    await pushDatedBranch("old", "2000-01-01T00:00:00Z");
    await pushDatedBranch("new", "2030-01-01T00:00:00Z");
    await commitOn(
      await addFakeCheckout(repo.dir, "aoyama-mid"),
      "mid",
      "2020-01-01T00:00:00Z"
    );
    await commitOn(
      await addFakeCheckout(repo.dir, "aoyama-tie"),
      "tie",
      "2000-01-01T00:00:00Z"
    );
    await commitOn(
      await addFakeCheckout(repo.dir, "aoyama-old"),
      "old",
      "2040-01-01T00:00:00Z"
    );
    await addFakeCheckout(repo.dir, "aoyama-detached");
    const ghost = await addFakeCheckout(repo.dir, "aoyama-ghost");

    const ghostGitDir = await git(
      ghost,
      "rev-parse",
      "--path-format=absolute",
      "--git-dir"
    );

    writeFileSync(
      path.join(ghostGitDir.trim(), "HEAD"),
      "ref: refs/heads/ghost\n"
    );
    useOvnfs();
    const result = await run(["--repo", repo.dir, "--offline"]);
    expect(result.branches).toStrictEqual([
      "new",
      "main",
      "mid",
      "old",
      "tie",
      "ghost",
    ]);
  });

  it("lists a name with a local and an origin ref once, at the newer of the two dates", async () => {
    await pushDatedBranch("x", "2040-01-01T00:00:00Z");
    await commitOn(repo.dir, "x", "2000-01-01T00:00:00Z");
    await git(repo.dir, "switch", "--quiet", "main");
    await pushDatedBranch("y", "2020-01-01T00:00:00Z");
    const result = await run(["--repo", repo.dir, "--offline"]);
    expect(result.branches).toStrictEqual(["x", "main", "y"]);
  });

  it("gives the main checkout as the repository of a --repo folder in a checkout", async () => {
    const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
    mkdirSync(path.join(checkout, "src"));
    useOvnfs();
    await expect(
      run(["--repo", path.join(checkout, "src"), "--offline"])
    ).resolves.toMatchObject({ name: "aoyama", repo: repo.dir });
  });

  it("runs no fetch in a checkout, and none offline", async () => {
    const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
    useOvnfs();
    const log = await logGitCalls();
    await expect(run(["--repo", repo.dir, "--offline"])).resolves.toMatchObject(
      { worktrees: [{ main: true }, checkoutEntry(checkout, null)] }
    );
    expect(readLog(log).filter((call) => call.includes("fetch"))).toStrictEqual(
      []
    );
    await run(["--repo", repo.dir]);
    expect(readLog(log).filter((call) => call.includes("fetch"))).toStrictEqual(
      [`-C ${repo.dir} fetch --prune origin`]
    );
  });

  it('starts no ovnfs process and lists no checkout with "checkout": "linked"', async () => {
    await addFakeCheckout(repo.dir, "aoyama-b");
    useOvnfs();
    writeFileSync(
      path.join(sandbox.pluginData, "config.json"),
      JSON.stringify({ checkout: "linked" })
    );
    const before = ovnfsLog().length;
    const result = await run(["--repo", repo.dir, "--offline"]);
    expect(result.worktrees).toStrictEqual([
      { ...MAIN_ENTRY, branch: "main", path: repo.dir },
    ]);
    expect(ovnfsLog().slice(before)).toStrictEqual([]);
  });

  it("fails with ovnfs_failed when ovnfs ls fails", async () => {
    useOvnfs();
    vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
    await expect(run(["--repo", repo.dir, "--offline"])).rejects.toMatchObject({
      code: "ovnfs_failed",
      message: "fake ovnfs: ls failed",
    });
  });
});
