import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  contract,
  git,
  gitShim,
  ignoreGlobally,
  logGitCalls,
  prepareRepos,
  ternLog,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/remove/remove.ts";
import {
  commitIn,
  mainSnapshot,
  mainWrites,
  NAME,
  openCheckout,
  rmLogged,
  setTeardown,
  setUpCheckoutRemoval,
} from "@/commands/remove/test/remove-checkout.test-utils.ts";
import { run as runProcess } from "@/core/proc/proc.ts";
import { rejection } from "@/core/proc/test/proc.test-utils.ts";
import type { TernProcess } from "@/tern/tern.ts";

let sandbox: Sandbox;
let repo: RepoFixture;

describe("remove a checkout", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ repo, sandbox } = await setUpCheckoutRemoval());
  });

  describe("work to lose", () => {
    it("stops on a commit that no remote and no local branch of the main checkout holds", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      const commit = await commitIn(dir);
      const before = await mainSnapshot();
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-checkout-dirty", { commit, worktree: dir })
      );
      expect({ kept: existsSync(dir), rm: rmLogged() }).toStrictEqual({
        kept: true,
        rm: false,
      });
      expect(ternLog()).toStrictEqual(["ls --json"]);
      expect(mainWrites(log)).toStrictEqual([]);
      await expect(mainSnapshot()).resolves.toStrictEqual(before);
    });

    it("counts the local branches of the main checkout as holders, and not its remote branches", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      const commit = await commitIn(dir);
      await git(
        repo.dir,
        "fetch",
        "--quiet",
        dir,
        `HEAD:refs/remotes/ovnfs/${NAME}/feature/x`
      );
      await expect(rejection(run([dir]))).resolves.toMatchObject({
        code: "dirty_worktree",
        extra: { changes: [`unpushed ${commit}`] },
      });
      await git(repo.dir, "fetch", "--quiet", dir, "HEAD:refs/heads/keep");
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: true,
        removed: dir,
      });
    });

    it("removes a checkout with an unpushed commit under --force and writes nothing to the main checkout", async () => {
      setTeardown("worktree+branch");

      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      await commitIn(dir);
      const before = await mainSnapshot();
      const log = await logGitCalls();
      await expect(run([dir, "--force"])).resolves.toMatchObject({
        branchDeleted: true,
        branchKept: null,
      });
      expect(existsSync(dir)).toBeFalsy();
      expect(mainWrites(log)).toStrictEqual([]);
      await expect(mainSnapshot()).resolves.toStrictEqual(before);
    });

    it("stops on a hard-to-rebuild file that is not the same as the file of the main checkout", async () => {
      await ignoreGlobally(".env");
      writeFileSync(path.join(repo.dir, ".env"), "SECRET=1\n");
      const dir = await openCheckout();
      writeFileSync(path.join(dir, ".env"), "SECRET=2\n");
      await expect(rejection(run([dir]))).resolves.toMatchObject({
        code: "dirty_worktree",
        extra: { files: ["!! .env"], hardToRebuild: [".env"] },
      });
      writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
      await expect(run([dir])).resolves.toMatchObject({ removed: dir });
    });

    it("stops on a stash entry that only the checkout holds, and --force removes it", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      writeFileSync(path.join(dir, "README.md"), "changed in the checkout\n");
      await git(dir, "stash", "push", "--quiet");
      const stash = await git(dir, "rev-parse", "--short", "refs/stash");
      await expect(rejection(run([dir]))).resolves.toMatchObject({
        code: "dirty_worktree",
        extra: { changes: [`stash ${stash.trim()}`] },
      });
      expect({ kept: existsSync(dir), rm: rmLogged() }).toStrictEqual({
        kept: true,
        rm: false,
      });
      await expect(run([dir, "--force"])).resolves.toMatchObject({
        removed: dir,
      });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("stops on a commit that only a tag of the checkout holds", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      await git(dir, "switch", "--quiet", "--detach");
      const commit = await commitIn(dir, "tagged only");
      await git(dir, "tag", "keep");
      await git(dir, "switch", "--quiet", "feature/x");
      await expect(rejection(run([dir]))).resolves.toMatchObject({
        code: "dirty_worktree",
        extra: { changes: [`unpushed ${commit}`] },
      });
      expect(rmLogged()).toBeFalsy();
    });

    it("lets a checkout go when the main checkout has the tag that holds its commit", async () => {
      const tagged = await git(
        repo.dir,
        "commit-tree",
        "HEAD^{tree}",
        "-p",
        "HEAD",
        "-m",
        "tagged in main"
      );

      await git(repo.dir, "tag", "keep", tagged.trim());

      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      await expect(run([dir])).resolves.toMatchObject({ removed: dir });
      expect(existsSync(dir)).toBeFalsy();
    });

    it("lets an untouched checkout go while the main checkout has a stash entry", async () => {
      writeFileSync(
        path.join(repo.dir, "README.md"),
        "stashed in the main checkout\n"
      );
      await git(repo.dir, "stash", "push", "--quiet");

      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      await expect(run([dir])).resolves.toMatchObject({ removed: dir });
    });

    it("stops on a stash entry that the checkout got from the main checkout once the main checkout drops it and prunes its objects", async () => {
      writeFileSync(
        path.join(repo.dir, "README.md"),
        "stashed in the main checkout\n"
      );
      await git(repo.dir, "stash", "push", "--quiet");
      const stash = await git(repo.dir, "rev-parse", "--short", "refs/stash");

      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      await git(repo.dir, "stash", "drop", "--quiet");
      await git(repo.dir, "gc", "--quiet", "--prune=now");
      await expect(rejection(run([dir]))).resolves.toMatchObject({
        code: "dirty_worktree",
        extra: { changes: [`stash ${stash.trim()}`] },
      });
    });

    it.each([
      ["amended", ["--amend", "-m", "wip amended"]],
      ["advanced", ["-m", "more wip"]],
    ])(
      "lets an untouched checkout go after the main checkout %s a branch that it did not push",
      async (_name, commitArgs) => {
        await git(repo.dir, "switch", "--quiet", "-c", "wip");
        await git(repo.dir, "commit", "--quiet", "--allow-empty", "-m", "wip");
        await git(repo.dir, "switch", "--quiet", "main");

        const dir = await openCheckout([
          "-c",
          "feature/x",
          "--track",
          "origin/feature/x",
        ]);

        await git(repo.dir, "switch", "--quiet", "wip");
        await git(
          repo.dir,
          "commit",
          "--quiet",
          "--allow-empty",
          ...commitArgs
        );
        await git(repo.dir, "switch", "--quiet", "main");
        await expect(run([dir])).resolves.toMatchObject({ removed: dir });
      }
    );

    it("lets an untouched checkout go in a repository with no origin after the main checkout commits on", async () => {
      await git(repo.dir, "remote", "remove", "origin");
      const dir = await openCheckout(["-c", "feature/x"]);
      await commitIn(repo.dir, "later");
      await expect(run([dir])).resolves.toMatchObject({ removed: dir });
      expect(existsSync(dir)).toBeFalsy();
    });

    it.each([
      [
        "keeps its origin",
        async () =>
          await Promise.resolve([
            "-c",
            "feature/x",
            "--track",
            "origin/feature/x",
          ]),
      ],
      [
        "has no origin",
        async () => {
          await git(repo.dir, "remote", "remove", "origin");

          return ["-c", "feature/x"];
        },
      ],
    ])(
      "lets an untouched checkout go when the main checkout %s and has more commits that no remote holds than fit on one command line",
      async (_name, setup) => {
        const switchArgs = await setup();

        const commits = Array.from(
          { length: 600 },
          (_, index) =>
            `commit refs/heads/bulk\ncommitter T <t@example.com> ${index + 1} +0000\ndata 0\n${index === 0 ? "from refs/heads/main\n" : ""}\n`
        );

        await expect(
          runProcess(["git", "-C", repo.dir, "fast-import", "--quiet"], {
            input: commits.join(""),
          })
        ).resolves.toMatchObject({ status: 0 });
        const dir = await openCheckout(switchArgs);
        await gitShim(
          'if [ $# -gt 500 ]; then echo "git: Argument list too long" >&2; exit 126; fi'
        );
        await expect(run([dir])).resolves.toMatchObject({ removed: dir });
      }
    );

    it("refuses a checkout with a busy block, with no ovnfs rm", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      writeTernLs({ work: [dir] });

      const agent: TernProcess = {
        argv: ["omp"],
        cwd: dir,
        name: "19.4.0",
        pid: 42_340,
      };

      writeFileSync(
        path.join(sandbox.ternDir, "process-1.json"),
        JSON.stringify({
          child: agent,
          foreground: agent,
          group: agent.pid,
          pane: 1,
        })
      );
      await expect(run([dir])).rejects.toMatchObject({ code: "busy_tabs" });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });
  });

  describe("work to lose on a branch that origin deleted", () => {
    it("stops on a commit of a squash-merged branch that origin deleted, until --force", async () => {
      const dir = await openCheckout(["-c", "feature/y"]);
      const commit = await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/y");
      await git(dir, "switch", "--quiet", "--detach", "origin/main");
      await git(dir, "branch", "--quiet", "-D", "feature/y");
      await git(dir, "push", "--quiet", "origin", ":feature/y");
      await git(dir, "update-ref", "refs/remotes/origin/feature/y", commit);
      await expect(rejection(run([dir]))).resolves.toMatchObject({
        code: "dirty_worktree",
        extra: { changes: [`unpushed ${commit}`] },
      });
      await expect(run([dir, "--force"])).resolves.toMatchObject({
        removed: dir,
      });
    });
  });
});
