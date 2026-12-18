import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/remove/remove.ts";
import { run as runProcess } from "@/core/proc.ts";
import { gitSucceeds } from "@/git/git.ts";
import type { TernProcess } from "@/tern/tern.ts";

import {
  addFakeCheckout,
  cliJson,
  contract,
  ghFixture,
  ghLog,
  git,
  gitShim,
  ignoreGlobally,
  logGitCalls,
  ovnfsLog,
  readLog,
  rejection,
  tempDir,
  ternLog,
  tmpRepo,
  useGithubOrigin,
  useOvnfs,
  useSandbox,
  writeTernLs,
} from "./helpers.ts";
import type { RepoFixture, Sandbox } from "./helpers.ts";

let sandbox: Sandbox;
let repo: RepoFixture;
let mount: string;

const NAME = "aoyama-feature-x";

/** The git calls that read the main checkout. Each other call in the main checkout writes to it. */
const READS = [
  "rev-parse",
  "rev-list",
  "for-each-ref",
  "remote get-url",
  "symbolic-ref",
  "branch --show-current",
  "cat-file",
  "ls-tree",
];

const hasBranch = async (branch: string): Promise<boolean> =>
  await gitSucceeds(
    repo.dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/heads/${branch}`
  );

const setTeardown = (teardown: string): void => {
  writeFileSync(
    path.join(sandbox.pluginData, "config.json"),
    JSON.stringify({ teardown })
  );
};

/**
 * Opens the checkout `name` of the main checkout at its HEAD with the fake `ovnfs`, then runs `git switch <switchArgs>` in it when given.
 *
 * @param switchArgs - The arguments that `git switch` gets in the checkout.
 * @param name - The name of the checkout in the `ovnfs` mount.
 * @returns The folder of the new checkout.
 */
const openCheckout = async (
  switchArgs: string[] = [],
  name = NAME
): Promise<string> => {
  const dir = await addFakeCheckout(repo.dir, name);

  if (switchArgs.length > 0) {
    await git(dir, "switch", "--quiet", ...switchArgs);
  }

  return dir;
};

/** Gives the main checkout a local `feature/x` at `origin/feature/x`. */
const mainBranch = async (): Promise<void> => {
  await git(
    repo.dir,
    "branch",
    "--quiet",
    "--no-track",
    "feature/x",
    "origin/feature/x"
  );
};

/**
 * Commits in `dir` and gives the short hash of the commit.
 *
 * @param dir - The folder of the checkout that gets the commit.
 * @param message - The message of the commit.
 * @returns The short hash of the new commit.
 */
const commitIn = async (dir: string, message = "wip"): Promise<string> => {
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", message);
  const short = await git(dir, "rev-parse", "--short", "HEAD");

  return short.trim();
};

/**
 * The refs, the status and the local config of the main checkout, without the `remote.ovnfs/` lines that ovnfs writes and removes.
 *
 * @returns The refs, the status and the local config of the main checkout, one text for each.
 */
const mainSnapshot = async (): Promise<string[]> => {
  const config = await git(repo.dir, "config", "--local", "--list");

  return [
    await git(repo.dir, "for-each-ref", "--format=%(refname) %(objectname)"),
    await git(repo.dir, "status", "--porcelain", "--ignored"),
    config
      .split("\n")
      .filter((line) => !line.startsWith("remote.ovnfs/"))
      .join("\n"),
  ];
};

/**
 * The git calls in the main checkout that write to it, other than the calls for the `ovnfs/<name>` remote that ovnfs adds and removes.
 *
 * @param log - The path of the log file that holds the git calls.
 * @returns The git calls that write to the main checkout, without the `-C <dir>` part.
 */
const mainWrites = (log: string): string[] =>
  readLog(log)
    .filter((line) => line.startsWith(`-C ${repo.dir} `))
    .map((line) => line.slice(`-C ${repo.dir} `.length))
    .filter(
      (call) =>
        !READS.some((read) => call.startsWith(`${read} `)) &&
        !call.startsWith("remote remove ovnfs/")
    );

const rmLogged = (): boolean =>
  ovnfsLog().some((line) => line.startsWith("rm "));

describe("remove a checkout", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
    await git(repo.dir, "fetch", "--quiet", "origin");
    mount = useOvnfs();
    writeTernLs({ work: [] });
  });

  describe("branch of the main checkout", () => {
    it("removes the checkout and writes nothing to the main checkout when it has no local branch of that name", async () => {
      const dir = await openCheckout([
        "-c",
        "feature/x",
        "--track",
        "origin/feature/x",
      ]);

      writeTernLs({ work: [repo.dir, dir] });
      const before = await mainSnapshot();
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-checkout-gone", { repo: repo.dir, worktree: dir })
      );
      expect(ovnfsLog()).toContain(`rm --force ${NAME}`);
      expect(existsSync(dir)).toBeFalsy();
      await expect(mainSnapshot()).resolves.toStrictEqual(before);
      expect({
        fetches: readLog(log).filter((line) => line.includes(" fetch")),
        gh: ghLog(),
      }).toStrictEqual({ fetches: [`-C ${dir} fetch --prune origin`], gh: [] });
    });

    it("deletes the branch of the main checkout that the checkout holds, with branch -D as its one write there, and fetches in the checkout", async () => {
      await mainBranch();
      await git(
        repo.dir,
        "config",
        "branch.feature/x.ternIssue",
        "https://github.com/virtusize/aoyama/issues/1"
      );
      const dir = await openCheckout(["feature/x"]);
      writeTernLs({ work: [repo.dir, dir, path.join(dir, "src")] });
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-deleted", { repo: repo.dir, worktree: dir })
      );
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
      expect(mainWrites(log)).toStrictEqual(["branch -D -- feature/x"]);
      await expect(
        git(
          repo.dir,
          "config",
          "--get-regexp",
          String.raw`^branch\.feature/x\.`
        )
      ).rejects.toMatchObject({ code: "git_failed" });
      const fetches = readLog(log).filter((line) => line.includes(" fetch"));
      expect(fetches).toStrictEqual([
        `-C ${dir} fetch --prune origin`,
        `-C ${dir} fetch origin`,
      ]);
    });

    it("deletes the branch of the main checkout under worktree+branch, also when it is not merged, with branch -D as its one write there and no fetch in it", async () => {
      setTeardown("worktree+branch");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/x");
      const log = await logGitCalls();
      await expect(run([dir])).resolves.toMatchObject({
        branch: "feature/x",
        branchDeleted: true,
        branchKept: null,
        warnings: [],
      });
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
      expect(mainWrites(log)).toStrictEqual(["branch -D -- feature/x"]);
      expect(
        readLog(log).filter((line) => line.startsWith(`-C ${repo.dir} fetch`))
      ).toStrictEqual([]);
    });

    it("keeps the branch under the policy worktree, with no gh and only the fetch of the guard in the checkout", async () => {
      setTeardown("worktree");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      const log = await logGitCalls();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-kept-policy", { repo: repo.dir, worktree: dir })
      );
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
      expect(ghLog()).toStrictEqual([]);
      expect(
        readLog(log).filter((line) => line.includes(" fetch"))
      ).toStrictEqual([`-C ${dir} fetch --prune origin`]);
    });

    it("keeps a branch whose checkout HEAD is not merged", async () => {
      await mainBranch();
      const tip = await git(repo.dir, "rev-parse", "feature/x");
      const dir = await openCheckout(["feature/x"]);
      await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/x");
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: ["kept local branch feature/x: not merged"],
      });
      expect(existsSync(dir)).toBeFalsy();
      await expect(git(repo.dir, "rev-parse", "feature/x")).resolves.toBe(tip);
    });

    it("keeps a branch of the main checkout with a commit that the checkout does not hold", async () => {
      setTeardown("worktree+branch");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await git(repo.dir, "switch", "--quiet", "feature/x");
      await commitIn(repo.dir, "later");
      await git(repo.dir, "switch", "--quiet", "main");
      const tip = await git(repo.dir, "rev-parse", "feature/x");
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-checkout-not-held", { repo: repo.dir, worktree: dir })
      );
      expect(existsSync(dir)).toBeFalsy();
      await expect(git(repo.dir, "rev-parse", "feature/x")).resolves.toBe(tip);
    });

    it("keeps a branch that the checkout does not hold under the policy worktree, with no warning", async () => {
      setTeardown("worktree");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await git(repo.dir, "switch", "--quiet", "feature/x");
      await commitIn(repo.dir, "later");
      await git(repo.dir, "switch", "--quiet", "main");
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: false,
        branchKept: "policy",
        warnings: [],
      });
    });

    it("deletes the branch when a merged pull request holds the checkout HEAD, a commit that the main checkout lacks", async () => {
      await useGithubOrigin();
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await commitIn(dir);
      await git(dir, "push", "--quiet", "origin", "feature/x");
      const head = await git(dir, "rev-parse", "HEAD");
      ghFixture(
        [
          "pr",
          "list",
          "--repo",
          "virtusize/aoyama",
          "--head=feature/x",
          "--state",
          "merged",
          "--json",
          "headRefOid",
        ],
        JSON.stringify([{ headRefOid: head.trim() }])
      );
      await expect(
        gitSucceeds(repo.dir, "cat-file", "-e", `${head.trim()}^{commit}`)
      ).resolves.toBeFalsy();
      await expect(run([dir])).resolves.toMatchObject({
        branchDeleted: true,
        branchKept: null,
      });
      await expect(hasBranch("feature/x")).resolves.toBeFalsy();
    });

    it("warns when the fetch in the checkout fails, and leaves the origin of the main checkout as it is", async () => {
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      await git(
        dir,
        "remote",
        "set-url",
        "origin",
        path.join(tempDir("gone"), "missing.git")
      );
      const result = await run([dir]);
      expect(result.branchDeleted).toBeTruthy();
      expect(result.warnings).toStrictEqual([
        expect.stringMatching(/^fetch failed: /u),
      ]);
      await expect(git(repo.dir, "remote", "get-url", "origin")).resolves.toBe(
        `${repo.origin}\n`
      );
    });

    it("gives no branch for a detached checkout, and leaves each branch of the main checkout, also one named null", async () => {
      setTeardown("worktree+branch");
      await git(repo.dir, "branch", "--quiet", "null");
      const dir = await openCheckout();
      await expect(cliJson(["remove", dir])).resolves.toStrictEqual(
        contract("remove-detached", { repo: repo.dir, worktree: dir })
      );
      expect(existsSync(dir)).toBeFalsy();
      await expect(hasBranch("null")).resolves.toBeTruthy();
    });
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
        async (): Promise<string[]> =>
          await Promise.resolve([
            "-c",
            "feature/x",
            "--track",
            "origin/feature/x",
          ]),
      ],
      [
        "has no origin",
        async (): Promise<string[]> => {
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

  describe("checkouts that tern-wt does not manage", () => {
    it("refuses a checkout with a name that is not <repo>-<slug>", async () => {
      const dir = await openCheckout([], "agent-1");
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is not ${mount}/aoyama-<slug>`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses a checkout of a folder that is not a main checkout", async () => {
      const sub = path.join(repo.dir, "sub");
      mkdirSync(sub);
      const dir = await addFakeCheckout(sub, "aoyama-x");
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is a checkout of ${sub}, not of a main checkout`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses a checkout opened on a different checkout", async () => {
      const first = await openCheckout([], "aoyama-a");
      const dir = await addFakeCheckout(first, "aoyama-a-b");
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is a checkout of ${first}, not of a main checkout`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("refuses a folder inside a checkout", async () => {
      const dir = await openCheckout();
      const inner = path.join(dir, "src");
      mkdirSync(inner);
      await expect(run([inner, "--force"])).rejects.toMatchObject({
        code: "not_managed",
        message: `${inner} is not the top directory of the checkout ${dir}`,
      });
      expect(rmLogged()).toBeFalsy();
      expect(existsSync(inner)).toBeTruthy();
    });

    it("refuses a checkout whose source folder is gone", async () => {
      const other = await tmpRepo("aoyama");
      const dir = await addFakeCheckout(other.dir, "aoyama-y");
      rmSync(other.dir, { force: true, recursive: true });
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is a checkout of ${other.dir}, not of a main checkout`,
      });
      expect(rmLogged()).toBeFalsy();
    });

    it("refuses a folder in no checkout and outside the worktree root", async () => {
      const outside = tempDir("outside");
      await expect(run([outside])).rejects.toMatchObject({
        code: "not_managed",
        message: `${outside} is not under ${path.join(sandbox.wtHome, "worktrees")}`,
      });
      expect(ovnfsLog()).toStrictEqual(["ls --json"]);
    });

    it('refuses a checkout and starts no ovnfs process when the options file says "checkout": "linked"', async () => {
      const dir = await openCheckout();
      writeFileSync(
        path.join(sandbox.pluginData, "config.json"),
        JSON.stringify({ checkout: "linked" })
      );
      const before = ovnfsLog();
      await expect(run([dir])).rejects.toMatchObject({
        code: "not_managed",
        message: `${dir} is not under ${path.join(sandbox.wtHome, "worktrees")}`,
      });
      expect(ovnfsLog()).toStrictEqual(before);
      expect(existsSync(dir)).toBeTruthy();
    });

    it("tears down a checkout whose ovnfs path goes through a symbolic link", async () => {
      const link = path.join(tempDir("link"), "ovnfs");
      mkdirSync(sandbox.ovnfsDir, { recursive: true });
      symlinkSync(sandbox.ovnfsDir, link);
      vi.stubEnv("FAKE_OVNFS_DIR", link);
      const listed = await openCheckout();
      expect(listed).toBe(path.join(link, "mount", NAME));
      await expect(run([listed])).resolves.toMatchObject({
        removed: path.join(mount, NAME),
      });
      expect(existsSync(listed)).toBeFalsy();
    });
  });

  describe("ovnfs failures", () => {
    it("gives ovnfs_failed when ovnfs rm fails, and closes no tab and keeps the branch", async () => {
      setTeardown("worktree+branch");
      await mainBranch();
      const dir = await openCheckout(["feature/x"]);
      writeTernLs({ work: [dir] });
      vi.stubEnv("FAKE_OVNFS_FAIL", "rm");
      await expect(run([dir])).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: rm failed",
      });
      expect(ternLog()).toStrictEqual(["ls --json", "process 1 --json"]);
      await expect(hasBranch("feature/x")).resolves.toBeTruthy();
      expect(existsSync(dir)).toBeTruthy();
    });

    it("gives ovnfs_failed when ovnfs ls fails", async () => {
      const dir = await openCheckout();
      vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
      await expect(run([dir])).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: ls failed",
      });
      expect(existsSync(dir)).toBeTruthy();
    });
  });
});
