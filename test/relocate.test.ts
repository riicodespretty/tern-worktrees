import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import type { CreateResult } from "@/commands/create/types.ts";

import {
  cliJson,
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
  useSandbox,
} from "./helpers.ts";
import type { RepoFixture, Sandbox } from "./helpers.ts";

const SUBMODULE_REFUSED =
  "recreated: git worktree move refused (fatal: working trees containing submodules cannot be moved or removed)";

let sandbox: Sandbox;
let repo: RepoFixture;

const stagingDirs = (): string[] =>
  readdirSync(sandbox.tmp).filter((name) => name.startsWith("tern-wt-carry-"));

const allowFileProtocol = (): void => {
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
  vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
};

const outsideWorktree = async (
  branch: string,
  ...flags: string[]
): Promise<string> => {
  const dir = path.join(tempDir("orca"), "wt");
  await git(repo.dir, "worktree", "add", "--quiet", ...flags, dir, branch);

  return dir;
};

const pushSubmoduleBranch = async (branch: string): Promise<void> => {
  const sub = await tmpRepo("sub");
  await git(repo.dir, "switch", "--quiet", "-c", branch);
  await git(
    repo.dir,
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "--quiet",
    "add",
    sub.dir,
    "sub"
  );
  await git(repo.dir, "commit", "--quiet", "-m", "add sub");
  await git(repo.dir, "push", "--quiet", "origin", branch);
  await git(repo.dir, "switch", "--quiet", "main");
  await git(repo.dir, "branch", "--quiet", "-D", branch);
};

const submoduleWorktree = async (): Promise<string> => {
  const old = await outsideWorktree(
    "origin/feature/s",
    "--track",
    "-b",
    "feature/s"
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

  return old;
};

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
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
  });

  describe("relocation", () => {
    it.each([
      ["inside", (): string => path.join(managedPath("feature-x"), "inner")],
      ["above", (): string => path.dirname(managedPath("feature-x"))],
    ])(
      "does not reuse a worktree %s the target path",
      async (_place, where) => {
        await git(
          repo.dir,
          "worktree",
          "add",
          "--quiet",
          "--track",
          "-b",
          "feature/x",
          where(),
          "origin/feature/x"
        );
        await expect(
          run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
        ).rejects.toMatchObject({
          code: "worktree_exists_elsewhere",
          extra: { existing: where() },
        });
      }
    );

    it("rejects a worktree elsewhere without --relocate", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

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
        contract("create-elsewhere", {
          branch: "feature/x",
          existing: old,
          target: managedPath("feature-x"),
        })
      );
    });

    it("moves a worktree into the root", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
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
        owner: "tern",
        status: "relocated",
        warnings: [],
      });
      expect(existsSync(old)).toBeFalsy();
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
    });

    it("moves a worktree elsewhere into the omp root", async () => {
      const base = tempDir("omp-wt");
      useOmp({ base, clone: true });

      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      const target = path.join(base, "aoyama", "feature-x");
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "worktree_exists_elsewhere",
        extra: { existing: old, target },
      });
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
        path: target,
        status: "relocated",
        warnings: [],
      });
      expect(existsSync(old)).toBeFalsy();
      await expect(headName(target)).resolves.toBe("feature/x");
    });

    it("unlocks a locked worktree before the move", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x",
        "--lock"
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
      ).resolves.toMatchObject({ status: "relocated", warnings: [] });
      expect(existsSync(old)).toBeFalsy();
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain("locked");
    });

    it("rejects a relocation onto an existing path and keeps the old worktree", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      mkdirSync(managedPath("feature-x"), { recursive: true });
      await expect(
        run([
          "--repo",
          repo.dir,
          "--branch",
          "feature/x",
          "--relocate",
          "--no-tab",
        ])
      ).rejects.toMatchObject({ code: "path_conflict" });
      await expect(headName(old)).resolves.toBe("feature/x");
    });

    it("rejects a dangling symbolic link at the target path", async () => {
      mkdirSync(path.dirname(managedPath("feature-x")), { recursive: true });
      symlinkSync(
        path.join(tempDir("gone"), "missing"),
        managedPath("feature-x")
      );
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: managedPath("feature-x") },
      });
    });

    it("recreates a managed worktree whose dir is gone", async () => {
      await run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"]);
      rmSync(managedPath("feature-x"), { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
    });

    it("leaves the stale record of another branch alone", async () => {
      const unmounted = await outsideWorktree("main", "-b", "feature/b");
      rmSync(unmounted, { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      rmSync(managedPath("feature-x"), { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.toContain(`worktree ${unmounted}\n`);
    });

    it("creates the worktree when the one elsewhere is gone", async () => {
      const old = await outsideWorktree(
        "origin/feature/x",
        "--track",
        "-b",
        "feature/x"
      );

      rmSync(old, { force: true, recursive: true });
      await expect(
        run(["--repo", repo.dir, "--branch", "feature/x", "--no-tab"])
      ).resolves.toMatchObject({ status: "created" });
      await expect(headName(managedPath("feature-x"))).resolves.toBe(
        "feature/x"
      );
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain(old);
    });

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

  describe("relocation of a worktree with an ignored nested repository", () => {
    it("carries an ignored folder that holds a repository of its own as one folder", async () => {
      await pushSubmoduleBranch("feature/s");
      allowFileProtocol();
      await ignoreGlobally("vendor-repo");
      const old = await submoduleWorktree();
      await git(old, "init", "--quiet", "vendor-repo");
      writeFileSync(path.join(old, "vendor-repo", "notes.md"), "notes\n");

      const result = await run([
        "--repo",
        repo.dir,
        "--branch",
        "feature/s",
        "--relocate",
        "--no-tab",
      ]);

      const nested = path.join(managedPath("feature-s"), "vendor-repo");
      expect(result).toMatchObject({
        carried: ["vendor-repo/"],
        status: "relocated",
      });
      expect(readFileSync(path.join(nested, "notes.md"), "utf-8")).toBe(
        "notes\n"
      );
      expect(existsSync(path.join(nested, ".git", "HEAD"))).toBeTruthy();
      expect(stagingDirs()).toStrictEqual([]);
    });
  });
});
