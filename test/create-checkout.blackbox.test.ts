import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { failed, succeeded, writeOptions } from "@test/blackbox.test-utils.ts";
import {
  commitOf,
  runCreate,
  setUpCreate,
  worktreePaths,
} from "@test/create.test-utils.ts";
import type { CreateSetup } from "@test/create.test-utils.ts";
import {
  addFakeCheckout,
  contract,
  git,
  headName,
  ignoreGlobally,
  managedPath,
  ompLog,
  ovnfsLog,
  prepareRepos,
  tempDir,
  useOmp,
  useOvnfs,
} from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

let setup: CreateSetup;
let mount: string;

const createFeature = async (...flags: string[]) =>
  await runCreate(
    "--repo",
    setup.repo.dir,
    "--branch",
    "feature/x",
    "--no-tab",
    ...flags
  );

const checkoutPath = (slug: string) => path.join(mount, `aoyama-${slug}`);

const ovnfsNews = () => ovnfsLog().filter((line) => line.startsWith("new "));

const leaveCheckout = async () => {
  await git(setup.repo.dir, "fetch", "--quiet", "origin");
  const dir = await addFakeCheckout(setup.repo.dir, "aoyama-feature-x");
  await git(dir, "switch", "--quiet", "--detach");

  return dir;
};

describe("tern-wt create in omp mode", () => {
  beforeAll(prepareRepos);

  let base: string;

  beforeEach(async () => {
    setup = await setUpCreate();
    base = tempDir("omp-wt");
  });

  it("reuses an omp worktree of the branch where it is, with owner omp", async () => {
    useOmp({ base, clone: true });
    const ompOwned = path.join(base, "feature-x-abc1234");
    await git(
      setup.repo.dir,
      "worktree",
      "add",
      "--quiet",
      "--track",
      "-b",
      "feature/x",
      ompOwned,
      "origin/feature/x"
    );
    await expect(createFeature()).resolves.toMatchObject(
      succeeded({
        kind: "linked",
        owner: "omp",
        path: ompOwned,
        status: "reused",
      })
    );
    expect(existsSync(path.join(base, "aoyama", "feature-x"))).toBeFalsy();
  });

  it("adds the worktree with omp worktree add in clone mode, and gives each omp warning the prefix omp:", async () => {
    useOmp({ base, clone: true });
    vi.stubEnv("FAKE_OMP_WARN", "clone failed; checked out instead");
    await ignoreGlobally(".env");
    writeFileSync(path.join(setup.repo.dir, ".env"), "SECRET=1\n");
    const target = path.join(base, "aoyama", "feature-x");
    await expect(createFeature()).resolves.toMatchObject(
      succeeded({
        owner: "tern",
        path: target,
        status: "created",
        warnings: ["omp: clone failed; checked out instead"],
      })
    );
    expect(
      ompLog().filter((line) => line.startsWith("worktree add"))
    ).toStrictEqual([
      `worktree add -q -C ${setup.repo.dir} ${target} feature/x`,
    ]);
    expect(readFileSync(path.join(target, ".env"), "utf-8")).toBe("SECRET=1\n");
  });

  it("fails with omp_failed when omp fails in /, and adds no worktree", async () => {
    useOmp({ base, clone: true });
    vi.stubEnv("FAKE_OMP_FAIL", "config");
    await expect(createFeature()).resolves.toStrictEqual(
      failed(
        "omp_failed",
        "omp config list failed: fake omp: config failed; the omp worktree root is unknown"
      )
    );
    await expect(worktreePaths(setup.repo.dir)).resolves.toStrictEqual([
      setup.repo.dir,
    ]);
  });
});

describe("tern-wt create with ovnfs checkouts", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
    mount = useOvnfs();
  });

  it("opens a checkout named <repo>-<slug> with ovnfs new <main> --name <name> --rev <commit>", async () => {
    const { repo } = setup;
    await expect(createFeature()).resolves.toStrictEqual(
      succeeded(
        contract("create-checkout", {
          branch: "feature/x",
          repo: repo.dir,
          worktree: checkoutPath("feature-x"),
        })
      )
    );
    expect(ovnfsNews()).toStrictEqual([
      `new ${repo.dir} --name aoyama-feature-x --rev ${await commitOf(repo.dir, "origin/feature/x")}`,
    ]);
    await expect(headName(checkoutPath("feature-x"))).resolves.toBe(
      "feature/x"
    );
  });

  it('makes a linked worktree and starts no ovnfs process with "checkout": "linked"', async () => {
    writeOptions(setup.sandbox, JSON.stringify({ checkout: "linked" }));
    await expect(createFeature()).resolves.toMatchObject(
      succeeded({
        kind: "linked",
        path: managedPath("feature-x"),
        status: "created",
      })
    );
    expect(ovnfsLog()).toStrictEqual([]);
  });

  it("fails with path_conflict when a checkout of a different branch has the name", async () => {
    await setup.repo.pushBranch("feature-x");
    await runCreate(
      "--repo",
      setup.repo.dir,
      "--branch",
      "feature-x",
      "--no-tab"
    );
    await expect(createFeature()).resolves.toStrictEqual(
      failed(
        "path_conflict",
        `${checkoutPath("feature-x")} exists and is not the worktree of feature/x`,
        { path: checkoutPath("feature-x") }
      )
    );
    expect(ovnfsNews()).toHaveLength(1);
  });

  it("fails with ovnfs_failed and makes no linked worktree when ovnfs fails", async () => {
    vi.stubEnv("FAKE_OVNFS_FAIL", "new");
    await expect(createFeature()).resolves.toStrictEqual(
      failed("ovnfs_failed", "fake ovnfs: new failed")
    );
    expect(existsSync(managedPath("feature-x"))).toBeFalsy();
    await expect(worktreePaths(setup.repo.dir)).resolves.toStrictEqual([
      setup.repo.dir,
    ]);
  });

  it("finishes a clean checkout that an earlier create left, with no new checkout", async () => {
    const dir = await leaveCheckout();
    await expect(createFeature()).resolves.toMatchObject(
      succeeded({
        kind: "checkout",
        path: dir,
        status: "created",
        warnings: [],
      })
    );
    await expect(headName(dir)).resolves.toBe("feature/x");
    expect(ovnfsNews()).toStrictEqual([
      `new ${setup.repo.dir} --name aoyama-feature-x --rev HEAD`,
    ]);
  });

  it("fails with dirty_worktree for a left checkout with work to lose, and leaves it as it was", async () => {
    const dir = await leaveCheckout();
    writeFileSync(path.join(dir, "README.md"), "draft\n");
    await expect(createFeature()).resolves.toStrictEqual(
      failed("dirty_worktree", `${dir} has work that finishing it would lose`, {
        changes: [" M README.md"],
        existing: dir,
        files: [" M README.md"],
        hardToRebuild: [],
      })
    );
    expect(readFileSync(path.join(dir, "README.md"), "utf-8")).toBe("draft\n");
    expect(ovnfsNews()).toHaveLength(1);
  });
});

describe("tern-wt create checkout locks", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
    mount = useOvnfs();
  });

  it("fails with path_conflict and the lock file as path while a live process holds the lock", async () => {
    const locks = path.join(setup.sandbox.wtHome, "locks");
    mkdirSync(locks, { mode: 0o700 });
    const lock = path.join(locks, "aoyama-feature-x.lock");

    const start = spawnSync(
      "/bin/ps",
      ["-o", "lstart=", "-p", String(process.pid)],
      { encoding: "utf-8" }
    ).stdout.trim();

    writeFileSync(lock, `${process.pid}\n${start}`);
    await expect(createFeature()).resolves.toStrictEqual(
      failed(
        "path_conflict",
        `${lock} holds the checkout aoyama-feature-x for the tern-wt process ${process.pid}`,
        { path: lock }
      )
    );
    expect(ovnfsNews()).toStrictEqual([]);
    expect(readFileSync(lock, "utf-8")).toBe(`${process.pid}\n${start}`);
  });

  it.each([
    [
      "a tern-wt folder that other users can write to",
      (home: string) => {
        chmodSync(home, 0o777);

        return home;
      },
    ],
    [
      "a file in the place of the lock folder",
      (home: string) => {
        writeFileSync(path.join(home, "locks"), "");

        return path.join(home, "locks");
      },
    ],
  ])(
    "fails with path_conflict and the folder as path for %s",
    async (_name, spoil) => {
      const folder = spoil(setup.sandbox.wtHome);
      await expect(createFeature()).resolves.toStrictEqual(
        failed(
          "path_conflict",
          `${folder} is not a folder that only this user can write, so it cannot hold the checkout locks`,
          { path: folder }
        )
      );
      expect(ovnfsNews()).toStrictEqual([]);
    }
  );

  it("makes the tern-wt folder and its lock folder with mode 700, and removes the lock at the end", async () => {
    const home = path.join(tempDir("fresh"), "tern-wt");
    vi.stubEnv("TERN_WT_HOME", home);
    await expect(createFeature()).resolves.toMatchObject(
      succeeded({ kind: "checkout", status: "created" })
    );
    expect(
      [home, path.join(home, "locks")].map((folder) =>
        statSync(folder).mode.toString(8).slice(-3)
      )
    ).toStrictEqual(["700", "700"]);
    expect(readdirSync(path.join(home, "locks"))).toStrictEqual([]);
  });
});
