import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  git,
  ovnfsLog,
  prepareRepos,
  spawnCli,
  tempDir,
  tmpRepo,
  useOmp,
  useOvnfs,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { Json, RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const ONE_LINE = /^[^\n]+\n$/u;

let sandbox: Sandbox;

const worktreeRoot = () => path.join(sandbox.wtHome, "worktrees");

const listJson = async (...args: string[]) => {
  const { status, stderr, stdout } = await spawnCli(["list", ...args]);
  expect({ status, stderr }).toStrictEqual({ status: 0, stderr: "" });
  expect(stdout).toMatch(ONE_LINE);

  // SAFETY: on exit 0, list prints one JSON object on standard output.
  return JSON.parse(stdout) as Json;
};

const failure = (code: string, message: string) => ({
  status: 1,
  stderr: `${message}\n`,
  stdout: `${JSON.stringify({ error: { code, message } })}\n`,
});

const row = (
  dir: string,
  main: string,
  branch: string | null,
  extra: { changed?: number; kind?: string; owner?: string } = {}
) => {
  const changed = extra.changed ?? 0;

  return {
    branch,
    changed,
    dirty: changed > 0,
    kind: extra.kind ?? "linked",
    owner: extra.owner ?? "tern",
    path: dir,
    repo: main,
  };
};

const checkoutRow = (dir: string, repo: string, branch: string | null) =>
  row(dir, repo, branch, { kind: "checkout" });

const addWorktree = async (
  target: RepoFixture,
  dirName: string,
  ...flags: string[]
) => {
  const dir = path.join(worktreeRoot(), path.basename(target.dir), dirName);
  await git(
    target.dir,
    "worktree",
    "add",
    "--quiet",
    ...flags,
    dir,
    "origin/main"
  );

  return dir;
};

describe("tern-wt list without a repository", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    sandbox = useSandbox();
    vi.stubEnv("HOME", tempDir("home"));
  });

  it("lists nothing when the worktree root is missing", async () => {
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [],
    });
    expect(existsSync(worktreeRoot())).toBeFalsy();
  });

  it("fails with ovnfs_failed when ovnfs ls fails", async () => {
    useOvnfs();
    vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
    await expect(spawnCli(["list"])).resolves.toStrictEqual(
      failure("ovnfs_failed", "fake ovnfs: ls failed")
    );
  });

  it("fails with not_a_repo for a --repo outside a repository", async () => {
    const plain = tempDir("plain");
    await expect(spawnCli(["list", "--repo", plain])).resolves.toStrictEqual(
      failure("not_a_repo", `${plain} is not in a git repository`)
    );
  });

  it("fails with omp_failed when omp config list fails, and lists no other root", async () => {
    useOmp({ clone: false });
    vi.stubEnv("FAKE_OMP_FAIL", "config");
    await expect(spawnCli(["list"])).resolves.toStrictEqual(
      failure(
        "omp_failed",
        "omp config list failed: fake omp: config failed; the omp worktree root is unknown"
      )
    );
  });
});

describe("tern-wt list", () => {
  beforeAll(prepareRepos);

  let repo: RepoFixture;

  beforeEach(async () => {
    sandbox = useSandbox();
    vi.stubEnv("HOME", tempDir("home"));
    repo = await tmpRepo("aoyama");
  });

  it("lists the linked worktrees first and then the managed checkouts, each group sorted by path", async () => {
    const second = await addWorktree(repo, "feature-b", "-b", "feature/b");
    const first = await addWorktree(repo, "feature-a", "-b", "feature/a");
    const mount = useOvnfs();
    const checkoutB = await addFakeCheckout(repo.dir, "aoyama-b");
    const checkoutA = await addFakeCheckout(repo.dir, "aoyama-a");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [
        row(first, repo.dir, "feature/a"),
        row(second, repo.dir, "feature/b"),
        checkoutRow(checkoutA, repo.dir, null),
        checkoutRow(checkoutB, repo.dir, null),
      ],
    });
  });

  it("with --repo lists only the worktrees of its main checkout, also for a folder in a checkout", async () => {
    const other = await tmpRepo("maui");
    const mine = await addWorktree(repo, "feature-x", "-b", "feature/x");
    await addWorktree(other, "feature-y", "-b", "feature/y");
    const mount = useOvnfs();
    const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
    await addFakeCheckout(other.dir, "maui-x");
    mkdirSync(path.join(checkout, "src"));
    await expect(
      listJson("--repo", path.join(checkout, "src"))
    ).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [
        row(mine, repo.dir, "feature/x"),
        checkoutRow(checkout, repo.dir, null),
      ],
    });
  });

  it("counts each changed or untracked file one time, and marks a worktree dirty only when changed is more than 0", async () => {
    const clean = await addWorktree(repo, "clean", "-b", "clean");
    const dirty = await addWorktree(repo, "dirty", "-b", "dirty");
    writeFileSync(path.join(dirty, "staged.txt"), "x\n");
    await git(dirty, "add", "staged.txt");
    writeFileSync(path.join(dirty, "staged.txt"), "y\n");
    writeFileSync(path.join(dirty, "README.md"), "changed\n");
    writeFileSync(path.join(dirty, "junk.txt"), "x\n");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [
        row(clean, repo.dir, "clean"),
        row(dirty, repo.dir, "dirty", { changed: 3 }),
      ],
    });
  });

  it("gives a null branch for a worktree with a detached HEAD", async () => {
    const detached = await addWorktree(repo, "pr-7", "--detach");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [row(detached, repo.dir, null)],
    });
  });

  it("adds the omp-owned worktrees with owner omp only with --all", async () => {
    const base = tempDir("omp-wt");
    useOmp({ base, clone: false });
    const mine = path.join(base, "aoyama", "feature-x");
    const ompOwned = path.join(base, "7-abc1234");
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
      ompOwned,
      "origin/main"
    );
    const managed = row(mine, repo.dir, "feature/x");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: null,
      root: base,
      warnings: [],
      worktrees: [managed],
    });
    await expect(listJson("--all")).resolves.toStrictEqual({
      checkoutRoot: null,
      root: base,
      warnings: [],
      worktrees: [row(ompOwned, repo.dir, "pr-7", { owner: "omp" }), managed],
    });
  });

  it('gives the ovnfs mount as checkoutRoot, and null with "checkout": "linked", which lists no checkout and starts no ovnfs process', async () => {
    const mount = useOvnfs();
    const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [checkoutRow(checkout, repo.dir, null)],
    });
    writeFileSync(
      path.join(sandbox.pluginData, "config.json"),
      JSON.stringify({ checkout: "linked" })
    );
    const before = ovnfsLog().length;
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRoot(),
      warnings: [],
      worktrees: [],
    });
    expect(ovnfsLog().slice(before)).toStrictEqual([]);
  });

  it("warns ovnfs status failed and gives the folder of the first checkout as checkoutRoot when ovnfs status fails", async () => {
    const mount = useOvnfs();
    const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
    vi.stubEnv("FAKE_OVNFS_FAIL", "status");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: mount,
      root: worktreeRoot(),
      warnings: ["ovnfs status failed: fake ovnfs: status failed"],
      worktrees: [checkoutRow(checkout, repo.dir, null)],
    });
  });

  it("keeps a worktree whose changes git cannot count, with a warning changed files not counted in <path>:", async () => {
    const broken = await addWorktree(repo, "feature-y", "-b", "feature/y");

    const index = await git(
      broken,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index"
    );

    writeFileSync(index.trim(), "not an index");
    await expect(listJson()).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRoot(),
      warnings: [
        `changed files not counted in ${broken}: fatal: ${index.trim()}: index file smaller than expected`,
      ],
      worktrees: [row(broken, repo.dir, "feature/y")],
    });
  });
});
