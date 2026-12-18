import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  contract,
  git,
  logGitCalls,
  ovnfsLog,
  readLog,
  tmpRepo,
  useOvnfs,
  useOvnfsWrapper,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/list/list.ts";
import {
  setUpList,
  worktreeRootDir,
} from "@/commands/list/test/list.test-utils.ts";

let sandbox: Sandbox;
let repo: RepoFixture;

const addWorktree = async (
  target: RepoFixture,
  dirName: string,
  branch: string
): Promise<string> => {
  const dir = path.join(worktreeRootDir(), path.basename(target.dir), dirName);
  await git(
    target.dir,
    "worktree",
    "add",
    "--quiet",
    "-b",
    branch,
    dir,
    "origin/main"
  );

  return dir;
};

/**
 * A `list` row of a managed checkout of the main checkout `main`.
 *
 * @param dir - The folder of the managed checkout.
 * @param main - The folder of the main checkout that the checkout comes from.
 * @param branch - The branch of the checkout, or `null` for a detached checkout.
 * @param changed - The count of changed files in the checkout.
 * @returns The `list` row of the checkout.
 */
const checkoutRow = (
  dir: string,
  main: string,
  branch: string | null,
  changed = 0
) => ({
  branch,
  changed,
  dirty: changed > 0,
  kind: "checkout",
  owner: "tern",
  path: dir,
  repo: main,
});

describe("list command with ovnfs checkouts", () => {
  beforeEach(async () => {
    ({ repo, sandbox } = await setUpList());
  });

  it("lists the managed checkouts of each repository after the linked worktrees, sorted by path, and leaves out the other checkouts", async () => {
    const other = await tmpRepo("maui");
    const linked = await addWorktree(repo, "feature-x", "feature/x");
    const detached = await addFakeCheckout(repo.dir, "aoyama-a");
    const onBranch = await addFakeCheckout(repo.dir, "aoyama-b");
    await git(onBranch, "switch", "--quiet", "-c", "feature/b");
    const dirty = await addFakeCheckout(other.dir, "maui-x");
    writeFileSync(path.join(dirty, "junk.txt"), "x\n");
    await addFakeCheckout(repo.dir, "fix-1");
    await addFakeCheckout(linked, "feature-x-c");

    const mount = useOvnfsWrapper({
      extra: [
        {
          git: false,
          name: "aoyama-nogit",
          path: path.join(sandbox.ovnfsDir, "mount", "aoyama-nogit"),
          source: repo.dir,
        },
      ],
    });

    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: linked,
          repo: repo.dir,
        },
        checkoutRow(detached, repo.dir, null),
        checkoutRow(onBranch, repo.dir, "feature/b"),
        checkoutRow(dirty, other.dir, null, 1),
      ],
    });
  });

  it("lists only the worktrees and checkouts of the repository of a --repo folder in a checkout, and runs no git in the checkouts of other repositories", async () => {
    const other = await tmpRepo("maui");
    const linked = await addWorktree(repo, "feature-x", "feature/x");
    const mine = await addFakeCheckout(repo.dir, "aoyama-b");
    const theirs = await addFakeCheckout(other.dir, "maui-x");
    mkdirSync(path.join(mine, "src"));
    const mount = useOvnfs();
    const log = await logGitCalls();
    await expect(
      run(["--repo", path.join(mine, "src")])
    ).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: linked,
          repo: repo.dir,
        },
        checkoutRow(mine, repo.dir, null),
      ],
    });
    expect(readLog(log).filter((call) => call.includes(theirs))).toStrictEqual(
      []
    );
  });

  it("lists each checkout under the repository it was opened on when two repositories have one folder name", async () => {
    const twin = await tmpRepo("aoyama");
    const mine = await addFakeCheckout(repo.dir, "aoyama-one");
    const theirs = await addFakeCheckout(twin.dir, "aoyama-two");
    useOvnfs();
    const listed = await run([]);
    expect(listed.worktrees).toStrictEqual([
      checkoutRow(mine, repo.dir, null),
      checkoutRow(theirs, twin.dir, null),
    ]);
    const scoped = await run(["--repo", twin.dir]);
    expect(scoped.worktrees).toStrictEqual([
      checkoutRow(theirs, twin.dir, null),
    ]);
  });

  it("runs no git in the source of a checkout whose name does not start with the folder name of its source", async () => {
    await addFakeCheckout(repo.dir, "zzz");
    useOvnfs();
    const log = await logGitCalls();
    await expect(run([])).resolves.toMatchObject({ worktrees: [] });
    expect(
      readLog(log).filter((call) => call.includes(repo.dir))
    ).toStrictEqual([]);
  });

  it("keeps a checkout whose changes git cannot count, with a warning", async () => {
    const broken = await addFakeCheckout(repo.dir, "aoyama-b");

    const index = await git(
      broken,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index"
    );

    writeFileSync(index.trim(), "not an index");
    useOvnfs();
    await expect(run([])).resolves.toMatchObject({
      warnings: [
        `changed files not counted in ${broken}: fatal: ${index.trim()}: index file smaller than expected`,
      ],
      worktrees: [checkoutRow(broken, repo.dir, null)],
    });
  });

  it("leaves out a checkout whose source is no longer a repository", async () => {
    const gone = await tmpRepo("gone");
    await addFakeCheckout(gone.dir, "gone-b");
    rmSync(gone.dir, { force: true, recursive: true });
    const mine = await addFakeCheckout(repo.dir, "aoyama-b");
    useOvnfs();
    await expect(run([])).resolves.toMatchObject({
      worktrees: [checkoutRow(mine, repo.dir, null)],
    });
  });

  it("gives the mount as the checkout root when ovnfs lists no checkout", async () => {
    const mount = useOvnfs();
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [],
    });
  });

  it('starts no ovnfs process and lists no checkout with "checkout": "linked"', async () => {
    await addFakeCheckout(repo.dir, "aoyama-b");
    useOvnfs();
    writeFileSync(
      path.join(sandbox.pluginData, "config.json"),
      JSON.stringify({ checkout: "linked" })
    );
    const before = ovnfsLog().length;
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [],
    });
    expect(ovnfsLog().slice(before)).toStrictEqual([]);
  });

  it("lists the checkouts with one ovnfs ls and one ovnfs status", async () => {
    await addFakeCheckout(repo.dir, "aoyama-a");
    await addFakeCheckout(repo.dir, "aoyama-b");
    await addFakeCheckout(repo.dir, "aoyama-c");
    useOvnfs();
    const before = ovnfsLog().length;
    await expect(run(["--all"])).resolves.toMatchObject({
      worktrees: [
        { kind: "checkout" },
        { kind: "checkout" },
        { kind: "checkout" },
      ],
    });
    expect(ovnfsLog().slice(before)).toStrictEqual([
      "ls --json",
      "status --json",
    ]);
  });

  it("fails with ovnfs_failed when ovnfs ls fails", async () => {
    useOvnfs();
    vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
    await expect(run([])).rejects.toMatchObject({
      code: "ovnfs_failed",
      message: "fake ovnfs: ls failed",
    });
  });

  it("takes the folder of the first checkout as the checkout root, with a warning, when ovnfs status fails", async () => {
    const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
    const mount = useOvnfs();
    vi.stubEnv("FAKE_OVNFS_FAIL", "status");
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRootDir(),
      warnings: ["ovnfs status failed: fake ovnfs: status failed"],
      worktrees: [checkoutRow(checkout, repo.dir, null)],
    });
  });

  it.each(["not json", "null", '{"mount":7}'])(
    "gives no checkout root and a warning when ovnfs lists no checkout and its status prints %s",
    async (status) => {
      useOvnfsWrapper({ status });
      await expect(run([])).resolves.toStrictEqual({
        checkoutRoot: null,
        root: worktreeRootDir(),
        warnings: ["ovnfs status failed: ovnfs status --json printed no mount"],
        worktrees: [],
      });
    }
  );

  it("answers list --all through the CLI main function with the contract fixture", async () => {
    const app = await tmpRepo("app");
    const feat = await addWorktree(app, "feat", "feat");
    const checkout = await addFakeCheckout(app.dir, "app-fix");
    await git(checkout, "switch", "--quiet", "-c", "fix");
    writeFileSync(path.join(checkout, "junk.txt"), "x\n");
    const checkoutRoot = useOvnfs();
    await expect(cliJson(["list", "--all"])).resolves.toStrictEqual(
      contract("list-all-checkout", {
        checkout,
        checkoutRoot,
        feat,
        repo: app.dir,
        root: worktreeRootDir(),
      })
    );
  });
});
