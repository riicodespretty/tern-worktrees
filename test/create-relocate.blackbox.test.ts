import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { failed, succeeded } from "@test/blackbox.test-utils.ts";
import {
  runCreate,
  setUpCreate,
  worktreePaths,
} from "@test/create.test-utils.ts";
import type { CreateSetup } from "@test/create.test-utils.ts";
import {
  ALLOW_FILE_PROTOCOL,
  contract,
  ghPrView,
  git,
  headName,
  ignoreGlobally,
  managedPath,
  prepareRepos,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  writeFiles,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const SUBMODULE_REFUSED =
  "recreated: git worktree move refused (fatal: working trees containing submodules cannot be moved or removed)";

let setup: CreateSetup;

const outsideWorktree = async (start: string, ...flags: string[]) => {
  const dir = path.join(tempDir("orca"), "wt");
  await git(setup.repo.dir, "worktree", "add", "--quiet", ...flags, dir, start);

  return dir;
};

const stagingDirs = () =>
  readdirSync(setup.sandbox.tmp)
    .filter((name) => name.startsWith("tern-wt-carry-"))
    .map((name) => path.join(setup.sandbox.tmp, name));

const pushSubmoduleBranch = async () => {
  const { repo } = setup;
  const sub = await tmpRepo("sub");
  await git(repo.dir, "switch", "--quiet", "-c", "feature/s");
  await git(
    repo.dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "add",
    sub.dir,
    "sub"
  );
  await git(repo.dir, "commit", "--quiet", "-m", "add sub");
  await git(repo.dir, "push", "--quiet", "origin", "feature/s");
  await git(repo.dir, "switch", "--quiet", "main");
  await git(repo.dir, "branch", "--quiet", "-D", "feature/s");
};

const initSubmodules = async (dir: string) => {
  await git(
    dir,
    "-c",
    ALLOW_FILE_PROTOCOL,
    "submodule",
    "--quiet",
    "update",
    "--init"
  );
};

const relocateSubmoduleBranch = async () =>
  await runCreate(
    "--repo",
    setup.repo.dir,
    "--branch",
    "feature/s",
    "--relocate",
    "--no-tab"
  );

describe("tern-wt create --relocate", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
  });

  it("gives worktree_exists_elsewhere with existing and target for a worktree elsewhere without --relocate", async () => {
    const old = await outsideWorktree(
      "origin/feature/x",
      "--track",
      "-b",
      "feature/x"
    );

    const target = managedPath("feature-x");
    await expect(
      runCreate("--repo", setup.repo.dir, "--branch", "feature/x", "--no-tab")
    ).resolves.toStrictEqual(
      failed(
        "worktree_exists_elsewhere",
        `feature/x has a worktree at ${old}; pass --relocate to move it to ${target}`,
        { existing: old, target }
      )
    );
    await expect(headName(old)).resolves.toBe("feature/x");
  });

  it("moves a worktree elsewhere into the worktree root with status relocated", async () => {
    const old = await outsideWorktree(
      "origin/feature/x",
      "--track",
      "-b",
      "feature/x"
    );

    await expect(
      runCreate(
        "--repo",
        setup.repo.dir,
        "--branch",
        "feature/x",
        "--relocate",
        "--no-tab"
      )
    ).resolves.toMatchObject(
      succeeded({
        carried: [],
        owner: "tern",
        path: managedPath("feature-x"),
        status: "relocated",
        warnings: [],
      })
    );
    expect(existsSync(old)).toBeFalsy();
    await expect(headName(managedPath("feature-x"))).resolves.toBe("feature/x");
  });

  it.each([[[]], [["--relocate"]]])(
    "opens the main checkout of the branch where it is, with owner main, kind null and status reused, with %j",
    async (flags) => {
      const { repo } = setup;
      writeTernLs({ work: [repo.dir] });
      await expect(
        runCreate("--repo", repo.dir, "--branch", "main", ...flags)
      ).resolves.toStrictEqual(
        succeeded(contract("create-main-checkout", { repo: repo.dir }))
      );
      await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([repo.dir]);
      await expect(headName(repo.dir)).resolves.toBe("main");
    }
  );
});

describe("tern-wt create --relocate of a worktree that git refuses to move", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
    await pushSubmoduleBranch();
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
    await ignoreGlobally(".env", "node_modules");
  });

  it("gives dirty_worktree for work to lose, keeps the old worktree, and stages nothing", async () => {
    const old = await outsideWorktree(
      "origin/feature/s",
      "--track",
      "-b",
      "feature/s"
    );

    await initSubmodules(old);
    writeFileSync(path.join(old, "junk.txt"), "x\n");

    await expect(relocateSubmoduleBranch()).resolves.toStrictEqual(
      failed(
        "dirty_worktree",
        `${old} has work that recreating it would lose`,
        {
          changes: ["?? junk.txt"],
          existing: old,
          files: ["?? junk.txt"],
          hardToRebuild: [],
        }
      )
    );
    expect(readFileSync(path.join(old, "junk.txt"), "utf-8")).toBe("x\n");
    await expect(headName(old)).resolves.toBe("feature/s");
    expect(existsSync(managedPath("feature-s"))).toBeFalsy();
    expect(stagingDirs()).toStrictEqual([]);
  });

  it("carries the hard-to-rebuild ignored files, lists them in carried, and does not carry build output", async () => {
    const old = await outsideWorktree(
      "origin/feature/s",
      "--track",
      "-b",
      "feature/s"
    );

    await initSubmodules(old);
    writeFiles(old, { ".env": "SECRET=1\n", "node_modules/x.js": "x\n" });

    await expect(relocateSubmoduleBranch()).resolves.toMatchObject(
      succeeded({
        carried: [".env"],
        path: managedPath("feature-s"),
        status: "relocated",
        warnings: [SUBMODULE_REFUSED],
      })
    );
    expect(
      readFileSync(path.join(managedPath("feature-s"), ".env"), "utf-8")
    ).toBe("SECRET=1\n");
    expect(
      existsSync(path.join(managedPath("feature-s"), "node_modules"))
    ).toBeFalsy();
    expect(existsSync(old)).toBeFalsy();
    expect(stagingDirs()).toStrictEqual([]);
  });

  it("gives staging for a failure after the copy, and keeps the copies there", async () => {
    await useGithubOrigin();
    ghPrView("feature/x", { fork: true });
    const old = await outsideWorktree("origin/feature/s", "-b", "pr-7");
    await initSubmodules(old);
    writeFileSync(path.join(old, ".env"), "SECRET=1\n");

    const result = await runCreate(
      "--repo",
      setup.repo.dir,
      "--pr",
      "7",
      "--relocate",
      "--no-tab"
    );

    const [staging = ""] = stagingDirs();
    expect(result).toStrictEqual(
      failed(
        "gh_failed",
        `fake gh: no fixture; the carried files stay in ${staging}`,
        { staging }
      )
    );
    expect(readFileSync(path.join(staging, ".env"), "utf-8")).toBe(
      "SECRET=1\n"
    );
  });
});
