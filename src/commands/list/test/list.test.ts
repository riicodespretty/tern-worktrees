import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  prepareRepos,
  tempDir,
  tmpRepo,
  useOmp,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { run } from "@/commands/list/list.ts";
import {
  addWorktree,
  setUpList,
  worktreeRootDir,
} from "@/commands/list/test/list.test-utils.ts";

let repo: RepoFixture;

describe("list command", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo } = await setUpList());
  });

  it("lists nothing when the worktree root is missing", async () => {
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [],
    });
  });

  it("lists the managed worktrees of every repo and skips other dirs", async () => {
    const other = await tmpRepo("maui");
    const clean = await addWorktree(repo, "feature-x", "-b", "feature/x");
    const detached = await addWorktree(repo, "PR-7", "--detach");
    const dirty = await addWorktree(other, "feature-y", "-b", "feature/y");
    writeFileSync(path.join(dirty, "junk.txt"), "x\n");
    mkdirSync(path.join(worktreeRootDir(), "aoyama", "plain"));
    mkdirSync(path.join(worktreeRootDir(), "aoyama", "broken", ".git"), {
      recursive: true,
    });
    mkdirSync(path.join(clean, "src"));
    writeFileSync(path.join(worktreeRootDir(), "aoyama", "note.txt"), "x\n");
    symlinkSync(clean, path.join(worktreeRootDir(), "aoyama", "link"));
    await git(
      repo.dir,
      "clone",
      "--quiet",
      repo.origin,
      path.join(worktreeRootDir(), "aoyama", "clone")
    );
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: clean,
          repo: repo.dir,
        },
        {
          branch: null,
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: detached,
          repo: repo.dir,
        },
        {
          branch: "feature/y",
          changed: 1,
          dirty: true,
          kind: "linked",
          owner: "tern",
          path: dirty,
          repo: other.dir,
        },
      ],
    });
  });

  it("does not look inside a checkout one level below the root", async () => {
    const clone = path.join(worktreeRootDir(), "aoyama");
    await git(repo.dir, "clone", "--quiet", repo.origin, clone);
    await git(
      clone,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "feature/x",
      path.join(clone, "feature-x"),
      "origin/main"
    );
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [],
    });
  });

  it("does not look inside the checkout at the root of --repo", async () => {
    const clone = path.join(worktreeRootDir(), "aoyama");
    await git(repo.dir, "clone", "--quiet", repo.origin, clone);
    const inner = path.join(clone, "feature-x");
    await git(
      clone,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "feature/x",
      inner,
      "origin/main"
    );

    const index = await git(
      inner,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index"
    );

    writeFileSync(index.trim(), "not an index");
    await expect(run(["--repo", repo.dir])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [],
    });
  });

  it("counts each changed file once", async () => {
    const dir = await addWorktree(repo, "feature-x", "-b", "feature/x");
    writeFileSync(path.join(dir, "staged.txt"), "x\n");
    await git(dir, "add", "staged.txt");
    writeFileSync(path.join(dir, "staged.txt"), "y\n");
    writeFileSync(path.join(dir, "junk.txt"), "x\n");
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 2,
          dirty: true,
          kind: "linked",
          owner: "tern",
          path: dir,
          repo: repo.dir,
        },
      ],
    });
  });

  it("adds nothing with --all when the root is not the omp root", async () => {
    const mine = await addWorktree(repo, "feature-x", "-b", "feature/x");
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "pr-7",
      path.join(worktreeRootDir(), "7-abc1234"),
      "origin/main"
    );
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "wt/1",
      path.join(worktreeRootDir(), "aoyama", "plain", "feature-z"),
      "origin/main"
    );
    await expect(run(["--all"])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: mine,
          repo: repo.dir,
        },
      ],
    });
  });

  it("lists only the worktrees of --repo", async () => {
    const other = await tmpRepo("maui");
    const mine = await addWorktree(repo, "feature-x", "-b", "feature/x");
    await addWorktree(other, "feature-y", "-b", "feature/y");
    await expect(run(["--repo", mine])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: mine,
          repo: repo.dir,
        },
      ],
    });
  });

  it("leaves out the worktrees of another repo with the same name under --repo", async () => {
    const twin = await tmpRepo("aoyama");
    const mine = await addWorktree(repo, "feature-x", "-b", "feature/x");
    await addWorktree(twin, "feature-y", "-b", "feature/y");
    await expect(run(["--repo", repo.dir])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: mine,
          repo: repo.dir,
        },
      ],
    });
  });

  it("lists only the tern-managed worktrees in the omp root", async () => {
    const base = tempDir("omp-wt");
    useOmp({ base, clone: false });
    const mine = path.join(base, "aoyama", "feature-x");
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
      path.join(base, "7-abc1234"),
      "origin/main"
    );
    await git(
      repo.dir,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "wt/1",
      path.join(base, "sandbox", "feature-z"),
      "origin/main"
    );
    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: base,
      warnings: [],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: mine,
          repo: repo.dir,
        },
      ],
    });
  });

  it("fails closed with omp_failed when omp fails, and does not list ~/.tern-wt/worktrees", async () => {
    useOmp({ clone: false });
    vi.stubEnv("FAKE_OMP_FAIL", "config");
    await expect(run([])).rejects.toMatchObject({
      code: "omp_failed",
      message:
        "omp config list failed: fake omp: config failed; the omp worktree root is unknown",
    });
  });

  it("rejects a --repo outside a repo", async () => {
    const plain = tempDir("plain");
    await expect(run(["--repo", plain])).rejects.toMatchObject({
      code: "not_a_repo",
      message: `${plain} is not in a git repository`,
    });
  });

  it("rejects unknown options", async () => {
    await expect(run(["--nope"])).rejects.toMatchObject({
      code: "ERR_PARSE_ARGS_UNKNOWN_OPTION",
    });
    await expect(run(["--nope"])).rejects.toThrow(/'--nope'/u);
  });
});
