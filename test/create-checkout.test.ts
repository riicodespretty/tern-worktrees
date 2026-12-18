import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import { run as list } from "@/commands/list/list.ts";
import { must } from "@/core/proc.ts";
import { gitRun } from "@/git/git.ts";

import {
  cliJson,
  contract,
  FIXTURE_BIN,
  ghFixture,
  ghPrView,
  git,
  gitShim,
  headName,
  managedPath,
  ompLog,
  ovnfsLog,
  readLog,
  rejection,
  tempDir,
  ternLog,
  tmpRepo,
  useGithubOrigin,
  useOmp,
  useOvnfs,
  useSandbox,
  writeTernLs,
} from "./helpers.ts";
import type { RepoFixture, Sandbox } from "./helpers.ts";

let sandbox: Sandbox;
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

const localBranches = async (): Promise<string> =>
  await git(
    repo.dir,
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    "refs/heads/"
  );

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

/** The keys of the options file that these tests write. */
interface TestOptions {
  checkout?: string;
  setup?: Record<string, string[]>;
}

const writeOptions = (options: TestOptions): void => {
  writeFileSync(
    path.join(sandbox.pluginData, "config.json"),
    JSON.stringify(options)
  );
};

/**
 * Opens a checkout with the fake ovnfs directly, as an agent or a different tool can do.
 *
 * @param dir - The folder of the repository that the checkout opens from.
 * @param name - The name that ovnfs gets after `--name`.
 * @param rev - The revision that ovnfs gets after `--rev`.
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

describe("create command with ovnfs", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
    mount = useOvnfs();
  });

  describe("new checkouts", () => {
    it("opens a checkout of the main checkout at the commit of the branch, and writes no branch to the main checkout", async () => {
      await expect(
        cliJson([
          "create",
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--no-tab",
        ])
      ).resolves.toStrictEqual(
        contract("create-checkout", {
          branch: "feature/x",
          repo: repo.dir,
          worktree: checkoutPath("feature-x"),
        })
      );
      expect(ovnfsNews()).toStrictEqual([
        `new ${repo.dir} --name aoyama-feature-x --rev ${await commit(repo.dir, "origin/feature/x")}`,
      ]);
      await expect(headName(checkoutPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
      await expect(
        gitRun(
          repo.dir,
          "rev-parse",
          "--verify",
          "--quiet",
          "refs/heads/feature/x"
        )
      ).resolves.toMatchObject({ status: 1 });
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(checkoutPath("feature-x"));
    });

    it("puts the checkout on a local branch of the main checkout and leaves that branch as it is", async () => {
      await git(repo.dir, "branch", "feature/local");
      const before = await localBranches();
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/local", "--no-tab"])
      ).resolves.toMatchObject({
        path: checkoutPath("feature-local"),
        status: "created",
      });
      await expect(headName(checkoutPath("feature-local"))).resolves.toBe(
        "feature/local"
      );
      expect(ovnfsNews()).toStrictEqual([
        `new ${repo.dir} --name aoyama-feature-local --rev ${await commit(repo.dir, "refs/heads/feature/local")}`,
      ]);
      await expect(localBranches()).resolves.toBe(before);
      await expect(
        gitRun(
          checkoutPath("feature-local"),
          "config",
          "--get",
          "branch.feature/local.merge"
        )
      ).resolves.toMatchObject({ status: 1 });
    });

    it.each([
      ["true", "origin/main\n"],
      ["false", null],
    ])(
      "starts a --new branch in the checkout with branch.autoSetupMerge=%s",
      async (setting, expected) => {
        await git(repo.dir, "config", "branch.autoSetupMerge", setting);
        await run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/y",
          "--new",
          "--no-tab",
        ]);
        await expect(commit(checkoutPath("feature-y"), "HEAD")).resolves.toBe(
          await commit(repo.dir, "origin/main")
        );
        await expect(headName(checkoutPath("feature-y"))).resolves.toBe(
          "feature/y"
        );
        await expect(
          upstream(checkoutPath("feature-y"), "feature/y")
        ).resolves.toBe(expected);
        await expect(
          gitRun(
            repo.dir,
            "rev-parse",
            "--verify",
            "--quiet",
            "refs/heads/feature/y"
          )
        ).resolves.toMatchObject({ status: 1 });
        await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
        await expect(
          upstream(checkoutPath("feature-x"), "feature/x")
        ).resolves.toBe("origin/feature/x\n");
      }
    );

    it("removes the checkout when git switch fails in it", async () => {
      await gitShim(
        'if [ "$3" = "switch" ]; then echo "fatal: refused" >&2; exit 1; fi'
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "git_failed",
        message: "fatal: refused",
      });
      expect(ovnfsLog()).toContain("rm --force aoyama-feature-x");
      expect(existsSync(checkoutPath("feature-x"))).toBeFalsy();
    });

    it("names the recovery of a checkout that it could not remove, and a second create finishes that checkout", async () => {
      const pathWithoutGitShim = process.env.PATH;
      await gitShim(
        'if [ "$3" = "switch" ]; then echo "fatal: refused" >&2; exit 1; fi'
      );
      vi.stubEnv("FAKE_OVNFS_FAIL", "rm");
      const dir = checkoutPath("feature-x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "git_failed",
        message: `fatal: refused; checkout aoyama-feature-x not removed: fake ovnfs: rm failed; run create again to finish it, or remove ${dir}`,
      });
      expect(ovnfsLog()).toContain("rm --force aoyama-feature-x");
      await expect(list(["--repo", repo.dir])).resolves.toMatchObject({
        worktrees: [{ kind: "checkout", owner: "tern", path: dir }],
      });
      vi.stubEnv("PATH", pathWithoutGitShim);
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ path: dir, status: "created" });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("gives the setup line of a new checkout", async () => {
      await useGithubOrigin();
      writeOptions({ setup: { "virtusize/aoyama": ["npm ci", "npm test"] } });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "checkout",
        setup: { line: "npm ci && npm test", typed: false },
        status: "created",
      });
    });

    describe("fork pull requests", () => {
      beforeEach(async () => {
        await useGithubOrigin();
        ghPrView("feature/x", { fork: true });
      });

      it("opens the checkout at the start commit and runs gh pr checkout in it", async () => {
        ghFixture(["pr", "checkout", "7", "--branch", "pr-7"], "");
        const shimDir = tempDir("gh-shim");
        const cwdLog = path.join(shimDir, "cwd.log");
        writeFileSync(
          path.join(shimDir, "gh"),
          `#!/bin/sh\npwd -P >> '${cwdLog}'\nexec '${path.join(FIXTURE_BIN, "gh")}' "$@"\n`,
          { mode: 0o755 }
        );
        vi.stubEnv("PATH", `${shimDir}:${process.env.PATH ?? ""}`);
        await expect(
          run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
        ).resolves.toMatchObject({
          branch: "pr-7",
          kind: "checkout",
          path: checkoutPath("pr-7"),
          status: "created",
        });
        expect(readLog(cwdLog).at(-1)).toBe(checkoutPath("pr-7"));
        expect(ovnfsNews()).toStrictEqual([
          `new ${repo.dir} --name aoyama-pr-7 --rev ${await commit(repo.dir, "origin/main")}`,
        ]);
      });

      it("removes the checkout when gh pr checkout fails", async () => {
        await expect(
          run(["--repo", repo.dir, "--pr", "7", "--no-tab"])
        ).rejects.toMatchObject({
          code: "gh_failed",
          message: "fake gh: no fixture",
        });
        expect(ovnfsLog()).toContain("rm --force aoyama-pr-7");
        expect(existsSync(checkoutPath("pr-7"))).toBeFalsy();
      });
    });
  });

  describe("reuse and refusals", () => {
    it("reuses the checkout of the branch, also from a folder in the checkout", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);

      const reused = {
        carried: [],
        kind: "checkout",
        owner: "tern",
        path: checkoutPath("feature-x"),
        repo: repo.dir,
        setup: null,
        status: "reused",
      };

      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject(reused);
      await expect(
        run([
          "--repo",
          checkoutPath("feature-x"),
          "--branch",
          "feature/x",
          "--no-tab",
        ])
      ).resolves.toMatchObject(reused);
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("reuses a managed checkout of another name whose HEAD is on the branch", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      await openWithOvnfs(repo.dir, "aoyama-mine", "HEAD");
      await git(
        checkoutPath("mine"),
        "switch",
        "--quiet",
        "--track",
        "-c",
        "feature/x",
        "origin/feature/x"
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        carried: [],
        kind: "checkout",
        path: checkoutPath("mine"),
        status: "reused",
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("refuses --new for a branch that a checkout holds or that origin has, before ovnfs opens one", async () => {
      await run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/y",
        "--new",
        "--no-tab",
      ]);
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/y", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/y already exists",
      });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--new", "--no-tab"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "branch feature/x already exists",
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("refuses a branch whose checkout name a checkout of another branch holds", async () => {
      await repo.pushBranch("feature-x");
      await run(["--repo", repo.dir, "--branch", "feature-x", "--no-tab"]);

      const error = await rejection(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      );

      expect(error).toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-x") },
        message: `${checkoutPath("feature-x")} exists and is not the worktree of feature/x`,
      });
      expect(ovnfsNews()).toHaveLength(1);
    });

    it("refuses a branch whose checkout name a checkout of another folder holds", async () => {
      const other = await tmpRepo("other");
      await openWithOvnfs(other.dir, "aoyama-feature-x", "HEAD");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feature-x") },
      });
      expect(ovnfsNews()).toStrictEqual([
        `new ${other.dir} --name aoyama-feature-x --rev HEAD`,
      ]);
    });

    it("reports an ovnfs failure with the message of ovnfs", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      const before = await localBranches();
      vi.stubEnv("FAKE_OVNFS_FAIL", "new");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: new failed",
      });
      await expect(localBranches()).resolves.toBe(before);
      vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
      await expect(
        run(["--repo", repo.dir, "--branch", "main", "--no-tab"])
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: ls failed",
      });
    });
  });

  describe("checkout names", () => {
    it("lowercases the checkout name and makes each character that ovnfs refuses a dash", async () => {
      await repo.pushBranch("Feat/Upper_1.2@x");
      await expect(
        run(["--repo", repo.dir, "--branch", "Feat/Upper_1.2@x", "--no-tab"])
      ).resolves.toMatchObject({
        path: checkoutPath("feat-upper_1.2-x"),
        status: "created",
      });
      await expect(headName(checkoutPath("feat-upper_1.2-x"))).resolves.toBe(
        "Feat/Upper_1.2@x"
      );
    });

    it("reuses the checkout of a repository whose folder name has uppercase letters", async () => {
      const upper = await tmpRepo("MyApp");
      await upper.pushBranch("feature/x");
      await run(["--repo", upper.dir, "--branch", "feature/x", "--no-tab"]);
      await expect(
        run(["--repo", upper.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        path: path.join(mount, "myapp-feature-x"),
        status: "reused",
      });
    });

    it("refuses a branch whose checkout name is the name of the checkout of a different branch", async () => {
      await repo.pushBranch("feat-x");
      await repo.pushBranch("feat@x");
      await run(["--repo", repo.dir, "--branch", "feat-x", "--no-tab"]);
      await expect(
        run(["--repo", repo.dir, "--branch", "feat@x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: checkoutPath("feat-x") },
      });
    });
  });

  describe("other worktree types", () => {
    it('makes a linked worktree and starts no ovnfs process with "checkout": "linked"', async () => {
      writeOptions({ checkout: "linked" });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "linked",
        path: managedPath("feature-x"),
        status: "created",
      });
      expect(ovnfsLog()).toStrictEqual([]);
    });

    it("opens a checkout, not an omp worktree, in omp clone mode", async () => {
      useOmp({ base: tempDir("omp-wt"), clone: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({
        kind: "checkout",
        path: checkoutPath("feature-x"),
      });
      expect(
        ompLog().filter((line) => line.startsWith("worktree add"))
      ).toStrictEqual([]);
    });

    it("keeps a branch that a linked worktree or the main checkout holds where it is", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--track",
        "-b",
        "feature/x",
        path.join(tempDir("elsewhere"), "x"),
        "origin/feature/x"
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({ code: "worktree_exists_elsewhere" });
      await expect(
        run(["--repo", repo.dir, "--branch", "main", "--no-tab"])
      ).resolves.toMatchObject({ kind: null, owner: "main", path: repo.dir });
      expect(ovnfsNews()).toStrictEqual([]);
    });

    it("relocates a linked worktree into the worktree root as a linked worktree, not as a checkout", async () => {
      await git(repo.dir, "fetch", "--quiet", "origin");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "--track",
        "-b",
        "feature/x",
        path.join(tempDir("elsewhere"), "x"),
        "origin/feature/x"
      );
      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--relocate",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        carried: [],
        kind: "linked",
        owner: "tern",
        path: managedPath("feature-x"),
        status: "relocated",
      });
      expect(ovnfsNews()).toStrictEqual([]);
    });

    it("opens the tab of a new checkout in the session that shows another checkout of the repository", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      writeTernLs({ work: [checkoutPath("feature-x")] });
      await run(["--repo", repo.dir, "--branch", "feature/z", "--new"]);
      expect(ternLog()).toContain(
        `new tab work --cwd ${checkoutPath("feature-z")} --json`
      );
    });
  });
});
