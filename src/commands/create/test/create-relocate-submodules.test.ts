import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  contract,
  headName,
  ghPrView,
  git,
  ignoreGlobally,
  managedPath,
  ompLog,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  useOmp,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/create/create.ts";
import {
  allowFileProtocol,
  outsideWorktree,
  pushSubmoduleBranch,
  setUpRelocation,
  stagingDirs,
  submoduleWorktree,
} from "@/commands/create/test/create-relocate.test-utils.ts";
import type { CreateResult } from "@/commands/create/types.ts";

const SUBMODULE_REFUSED =
  "recreated: git worktree move refused (fatal: working trees containing submodules cannot be moved or removed)";

let sandbox: Sandbox;
let repo: RepoFixture;

const expectKept = async (old: string, changes: string[]): Promise<void> => {
  await expect(
    run(["--repo", repo.dir, "--branch", "feature/s", "--relocate", "--no-tab"])
  ).rejects.toMatchObject({
    code: "dirty_worktree",
    extra: { changes, existing: old, files: changes, hardToRebuild: [] },
    message: `${old} has work that recreating it would lose`,
  });
  await expect(headName(old)).resolves.toBe("feature/s");
  expect(existsSync(managedPath("feature-s"))).toBeFalsy();
};

/**
 * Relocates a locked submodule worktree with an ignored `.env` of mode 000, so that copying the file out fails.
 * Gives the settled run and the path of the first worktree.
 *
 * @returns The settled run as `failure` and the path of the first worktree as `old`.
 */
const failCopyOut = async (): Promise<{
  failure: Promise<unknown>;
  old: string;
}> => {
  await ignoreGlobally(".env");
  const old = await submoduleWorktree();
  await git(repo.dir, "worktree", "lock", "--reason", "on usb", old);
  const env = path.join(old, ".env");
  writeFileSync(env, "SECRET=1\n", { mode: 0o000 });

  const failure = run([
    "--repo",
    repo.dir,
    "--branch",
    "feature/s",
    "--relocate",
    "--no-tab",
  ]).finally(() => {
    chmodSync(env, 0o600);
  });

  await Promise.allSettled([failure]);

  return { failure, old };
};

const expectLockedKept = async (old: string): Promise<void> => {
  await expect(headName(old)).resolves.toBe("feature/s");
  await expect(
    git(repo.dir, "worktree", "list", "--porcelain")
  ).resolves.toContain("locked on usb");
  expect(existsSync(managedPath("feature-s"))).toBeFalsy();
};

describe("create command", () => {
  beforeEach(async () => {
    ({ repo, sandbox } = await setUpRelocation());
  });

  describe("relocation", () => {
    describe("with submodules", () => {
      beforeEach(async () => {
        await pushSubmoduleBranch("feature/s");
      });

      it("stops on a dirty worktree that git refuses to move, and stages nothing", async () => {
        await ignoreGlobally(".env");
        const old = await submoduleWorktree();
        writeFileSync(path.join(old, "junk.txt"), "x\n");
        writeFileSync(path.join(old, ".env"), "SECRET=1\n");
        await expectKept(old, ["?? junk.txt"]);
        await expect(
          cliJson([
            "create",
            "--repo",
            repo.dir,
            "--branch",
            "feature/s",
            "--relocate",
            "--no-tab",
          ])
        ).resolves.toStrictEqual(contract("relocate-dirty", { worktree: old }));
        expect(existsSync(path.join(old, "junk.txt"))).toBeTruthy();
        expect(stagingDirs()).toStrictEqual([]);
        await expect(
          git(repo.dir, "worktree", "list", "--porcelain")
        ).resolves.not.toContain("locked");
      });

      it("stops on an untracked file that status.showUntrackedFiles hides", async () => {
        const old = await submoduleWorktree();
        await git(repo.dir, "config", "status.showUntrackedFiles", "no");
        writeFileSync(path.join(old, "notes.txt"), "x\n");
        await expectKept(old, ["?? notes.txt"]);
        expect(existsSync(path.join(old, "notes.txt"))).toBeTruthy();
      });

      it("carries the ignored files that are hard to rebuild into the recreated worktree", async () => {
        allowFileProtocol();
        await ignoreGlobally(".env*", "node_modules", "tool.sh");
        const old = await submoduleWorktree();
        writeFileSync(path.join(old, ".env"), "SECRET=1\n");
        writeFileSync(path.join(old, "sub", ".env.local"), "LOCAL=1\n");
        writeFileSync(path.join(old, "tool.sh"), "#!/bin/sh\n", {
          mode: 0o700,
        });
        symlinkSync(".env", path.join(old, ".env.link"));
        mkdirSync(path.join(old, "node_modules"));
        writeFileSync(path.join(old, "node_modules", "x.js"), "x\n");

        // SAFETY: without --suggest, run gives a CreateResult.
        const result = (await run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/s",
          "--relocate",
          "--no-tab",
        ])) as CreateResult;

        const target = managedPath("feature-s");

        const read = (file: string): string =>
          readFileSync(path.join(target, file), "utf-8");

        expect({
          carried: result.carried.toSorted(),
          env: read(".env"),
          link: readlinkSync(path.join(target, ".env.link")),
          local: read("sub/.env.local"),
          mode: statSync(path.join(target, "tool.sh"))
            .mode.toString(8)
            .slice(-3),
          nodeModules: existsSync(path.join(target, "node_modules")),
          old: existsSync(old),
          staging: stagingDirs(),
          status: result.status,
          warnings: result.warnings,
        }).toStrictEqual({
          carried: [".env", ".env.link", "sub/.env.local", "tool.sh"],
          env: "SECRET=1\n",
          link: ".env",
          local: "LOCAL=1\n",
          mode: "700",
          nodeModules: false,
          old: false,
          staging: [],
          status: "relocated",
          warnings: [SUBMODULE_REFUSED],
        });
      });

      it("does not carry the files under a segment that the options file lists for the repository", async () => {
        allowFileProtocol();
        await useGithubOrigin();
        writeFileSync(
          path.join(sandbox.pluginData, "config.json"),
          JSON.stringify({
            rebuildable: { "virtusize/aoyama": ["test-results"] },
          })
        );
        await ignoreGlobally(".env", "test-results");
        const old = await submoduleWorktree();
        writeFileSync(path.join(old, ".env"), "SECRET=1\n");
        mkdirSync(path.join(old, "test-results"));
        writeFileSync(
          path.join(old, "test-results", "r.xml"),
          "<testsuite/>\n"
        );

        const result = await run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/s",
          "--relocate",
          "--no-tab",
        ]);

        expect(result).toMatchObject({
          carried: [".env"],
          status: "relocated",
        });
        expect(
          existsSync(path.join(managedPath("feature-s"), "test-results"))
        ).toBeFalsy();
      });

      it("keeps the staged copy of a carried file that the new worktree already has", async () => {
        allowFileProtocol();
        await ignoreGlobally(".env", "secrets");
        const old = await submoduleWorktree();
        writeFileSync(path.join(old, ".env"), "SECRET=1\n");
        mkdirSync(path.join(old, "secrets"));
        writeFileSync(path.join(old, "secrets", "key"), "KEY\n");
        writeFileSync(
          path.join(repo.dir, ".git", "hooks", "post-checkout"),
          "#!/bin/sh\necho hook > .env\n",
          { mode: 0o755 }
        );

        const result = await run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/s",
          "--relocate",
          "--no-tab",
        ]);

        const [staging] = stagingDirs();
        const stagingDir = path.join(sandbox.tmp, staging);
        expect(result).toMatchObject({
          carried: ["secrets/key"],
          status: "relocated",
          warnings: [
            SUBMODULE_REFUSED,
            `not carried: .env exists in the new worktree; the old copy stays in ${stagingDir}`,
          ],
        });
        expect(
          readFileSync(path.join(managedPath("feature-s"), ".env"), "utf-8")
        ).toBe("hook\n");
        expect(
          readFileSync(
            path.join(managedPath("feature-s"), "secrets", "key"),
            "utf-8"
          )
        ).toBe("KEY\n");
        expect(readFileSync(path.join(stagingDir, ".env"), "utf-8")).toBe(
          "SECRET=1\n"
        );
      });

      it("keeps the staging dir and names it when copying a file back fails", async () => {
        allowFileProtocol();
        await ignoreGlobally("conf");
        const old = await submoduleWorktree();
        mkdirSync(path.join(old, "conf"));
        writeFileSync(path.join(old, "conf", "key"), "KEY\n");
        writeFileSync(
          path.join(repo.dir, ".git", "hooks", "post-checkout"),
          "#!/bin/sh\necho x > conf\n",
          { mode: 0o755 }
        );

        const failure = run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/s",
          "--relocate",
          "--no-tab",
        ]);

        await expect(failure).rejects.toMatchObject({ code: "git_failed" });
        const stagingDir = path.join(sandbox.tmp, stagingDirs()[0]);
        await expect(failure).rejects.toMatchObject({
          extra: { staging: stagingDir },
        });
        await expect(failure).rejects.toThrow(
          `; the carried files stay in ${stagingDir}`
        );
        expect(
          readFileSync(path.join(stagingDir, "conf", "key"), "utf-8")
        ).toBe("KEY\n");
      });

      it("keeps the staging dir and the error code when recreating the worktree fails", async () => {
        await useGithubOrigin();
        ghPrView("feature/x", { fork: true });
        await ignoreGlobally(".env");
        const old = path.join(tempDir("orca"), "wt");
        await git(
          repo.dir,
          "worktree",
          "add",
          "--quiet",
          "-b",
          "pr-7",
          old,
          "origin/feature/s"
        );
        await git(
          old,
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "--quiet",
          "update",
          "--init"
        );
        writeFileSync(path.join(old, ".env"), "SECRET=1\n");

        const answer = await cliJson([
          "create",
          "--repo",
          repo.dir,
          "--pr",
          "7",
          "--relocate",
          "--no-tab",
        ]);

        const stagingDir = path.join(sandbox.tmp, stagingDirs()[0]);
        expect(answer).toStrictEqual(
          contract("relocate-staging", { staging: stagingDir })
        );
        expect(readFileSync(path.join(stagingDir, ".env"), "utf-8")).toBe(
          "SECRET=1\n"
        );
      });

      it("stops on a submodule commit that no remote holds", async () => {
        const old = await submoduleWorktree();
        const sub = path.join(old, "sub");
        await git(
          sub,
          "commit",
          "--quiet",
          "--allow-empty",
          "-m",
          "local only"
        );
        const commit = await git(sub, "rev-parse", "--short", "HEAD");
        await git(old, "commit", "--quiet", "-am", "bump sub");
        await expectKept(old, [`sub: unpushed ${commit.trim()}`]);
        await expect(git(sub, "rev-parse", "--short", "HEAD")).resolves.toBe(
          commit
        );
      });

      it("locks a locked worktree again when it stops", async () => {
        const old = await submoduleWorktree();
        await git(repo.dir, "worktree", "lock", "--reason", "on usb", old);
        writeFileSync(path.join(old, "junk.txt"), "x\n");
        await expectKept(old, ["?? junk.txt"]);
        await expect(
          git(repo.dir, "worktree", "list", "--porcelain")
        ).resolves.toContain("locked on usb");
      });

      it("recreates a clean worktree that git refuses to move", async () => {
        allowFileProtocol();
        const old = await submoduleWorktree();
        await expect(
          run([
            "--repo",
            repo.dir,
            "--branch",
            "feature/s",
            "--relocate",
            "--no-tab",
          ])
        ).resolves.toMatchObject({
          carried: [],
          status: "relocated",
          warnings: [SUBMODULE_REFUSED],
        });
        expect(existsSync(old)).toBeFalsy();
        await expect(headName(managedPath("feature-s"))).resolves.toBe(
          "feature/s"
        );
        expect(
          existsSync(path.join(managedPath("feature-s"), "sub", "README.md"))
        ).toBeTruthy();
      });

      it("initialises the submodules of a worktree that git moves", async () => {
        allowFileProtocol();
        await outsideWorktree("origin/feature/s", "--track", "-b", "feature/s");
        await expect(
          run([
            "--repo",
            repo.dir,
            "--branch",
            "feature/s",
            "--relocate",
            "--no-tab",
          ])
        ).resolves.toMatchObject({
          carried: [],
          status: "relocated",
          warnings: [],
        });
        expect(
          existsSync(path.join(managedPath("feature-s"), "sub", "README.md"))
        ).toBeTruthy();
      });

      it("keeps the old worktree, its lock and the staging dir when copying a file out fails", async () => {
        const { failure, old } = await failCopyOut();
        expect(stagingDirs()).toHaveLength(1);
        const stagingDir = path.join(sandbox.tmp, stagingDirs()[0]);
        await expect(failure).rejects.toMatchObject({
          code: "git_failed",
          extra: { staging: stagingDir },
        });
        await expect(failure).rejects.toThrow(
          `; the carried files stay in ${stagingDir}`
        );
        await expectLockedKept(old);
      });

      it("recreates through plain git in omp clone mode, so the old ignored files win over the copies of the main checkout", async () => {
        allowFileProtocol();
        await ignoreGlobally(".env");
        const base = tempDir("omp-wt");
        useOmp({ base, clone: true });
        writeFileSync(path.join(repo.dir, ".env"), "MAIN\n");
        const old = await submoduleWorktree();
        writeFileSync(path.join(old, ".env"), "OLD\n");
        const target = path.join(base, "aoyama", "feature-s");
        await expect(
          run([
            "--repo",
            repo.dir,
            "--branch",
            "feature/s",
            "--relocate",
            "--no-tab",
          ])
        ).resolves.toMatchObject({
          carried: [".env"],
          path: target,
          status: "relocated",
          warnings: [SUBMODULE_REFUSED],
        });
        expect(readFileSync(path.join(target, ".env"), "utf-8")).toBe("OLD\n");
        expect(
          ompLog().filter((line) => line.startsWith("worktree add"))
        ).toStrictEqual([]);
      });

      it("warns when the submodule update fails and keeps the worktree", async () => {
        const result = await run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/s",
          "--no-tab",
        ]);

        expect(result).toMatchObject({ status: "created" });
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0]).toMatch(
          /^submodule update failed: .*transport 'file' not allowed.*\S$/su
        );
        await expect(headName(managedPath("feature-s"))).resolves.toBe(
          "feature/s"
        );
        await expect(
          run(["--repo", repo.dir, "--branch", "feature/s", "--no-tab"])
        ).resolves.toMatchObject({ status: "reused", warnings: [] });
      });
    });

    describe("with a submodule folder that is not initialized", () => {
      beforeEach(async () => {
        await pushSubmoduleBranch("feature/s");
      });

      it("stops on a file there, and carries nothing", async () => {
        allowFileProtocol();
        const vendor = await tmpRepo("vendor");
        const old = await submoduleWorktree();
        await git(old, "submodule", "--quiet", "add", vendor.origin, "vendor");
        await git(old, "commit", "--quiet", "-m", "add vendor");
        await git(old, "submodule", "--quiet", "deinit", "--force", "vendor");
        writeFileSync(path.join(old, "vendor", "notes.md"), "notes\n");
        await expect(
          run([
            "--repo",
            repo.dir,
            "--branch",
            "feature/s",
            "--relocate",
            "--no-tab",
          ])
        ).rejects.toMatchObject({
          code: "dirty_worktree",
          extra: {
            changes: [],
            existing: old,
            files: ["!! vendor/notes.md"],
            hardToRebuild: ["vendor/notes.md"],
          },
        });
        expect(existsSync(path.join(old, "vendor", "notes.md"))).toBeTruthy();
        expect(existsSync(managedPath("feature-s"))).toBeFalsy();
        expect(stagingDirs()).toStrictEqual([]);
      });
    });
  });
});
