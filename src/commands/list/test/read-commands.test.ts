import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { gitRunner, ovnfsNew } from "@test/harness/global-setup.ts";
import { contract, useRepo } from "@test/harness/repo.ts";
import type { Repo } from "@test/harness/repo.ts";
import type { Handler } from "@test/harness/tools.ts";
import {
  failGit,
  fakeOvnfs,
  fakeTool,
  harnessState,
  spawned,
} from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

const failed = (code: string, message: string) => ({
  code: 1,
  json: { error: { code, message } },
  stderr: `${message}\n`,
});

const gitCalls = () => spawned().filter(([program]) => program === "git");

const wtRoot = (repo: Repo) => path.join(repo.home, "tern-wt", "worktrees");

const useOmpRoot = (repo: Repo) => {
  const root = path.join(repo.home, "omp-wt");
  vi.stubEnv("TERN_WT_HOME", "");
  fakeTool("omp", () => ({
    stdout: JSON.stringify({ "worktree.base": { value: root } }),
  }));

  return root;
};

const cloneApp = async (repo: Repo, source: string) => {
  const app = path.join(path.dirname(repo.root), "app");
  await repo.git("clone", "-q", source, app);

  return app;
};

const useGithubOrigin = async (repo: Repo, dir: string, bare: string) => {
  const served = path.join(repo.home, "github");
  mkdirSync(path.join(served, "me"), { recursive: true });
  symlinkSync(bare, path.join(served, "me", "app.git"));
  vi.stubEnv(
    "GIT_SSH_COMMAND",
    `sh -c 'for a; do c=$a; done; cd ${served} && eval "git \${c#git-}"' ssh`
  );
  await repo.git(
    "-C",
    dir,
    "remote",
    "set-url",
    "origin",
    "git@github.com:me/app.git"
  );
};

const datedCommit = async (repo: Repo, dir: string, date: string) => {
  vi.stubEnv("GIT_COMMITTER_DATE", date);
  await repo.git("-C", dir, "commit", "-q", "--allow-empty", "-m", date);
  vi.stubEnv("GIT_COMMITTER_DATE", undefined);
};

const PR = {
  headRefName: "fix-login",
  isCrossRepository: false,
  number: 7,
  title: "Fix login",
};

describe("branches", () => {
  const repo = useRepo("origin");

  const appWithX = async () => {
    const bare = path.join(path.dirname(repo.root), "origin.git");
    const app = await cloneApp(repo, bare);
    await repo.git("-C", app, "switch", "-q", "-c", "x");
    await datedCommit(repo, app, "2030-01-01T00:00:00Z");
    await repo.git("-C", app, "push", "-q", "origin", "x");
    await repo.git("-C", app, "switch", "-q", "main");
    await repo.git("-C", app, "branch", "-q", "-D", "x");
    await repo.git("-C", app, "tag", "v1");
    await repo.git("-C", app, "update-ref", "refs/remotes/upstream/u", "HEAD");

    return { app, bare };
  };

  it("gives the contract fixture online, after one fetch with prune", async () => {
    const { app, bare } = await appWithX();
    await useGithubOrigin(repo, app, bare);
    const gh = fakeTool("gh", () => ({ stdout: JSON.stringify([PR]) }));
    const worktree = path.join(wtRoot(repo), "app", "x");
    await repo.git("-C", app, "worktree", "add", "-q", worktree, "x");
    await repo.git(
      "-C",
      app,
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(wtRoot(repo), ".pool", "app")
    );
    const run = await repo.cli("branches", "--repo", path.join(app, "src"));
    expect(run.json).toStrictEqual(
      contract("branches", { repo: app, worktree })
    );
    expect(gh.calls).toStrictEqual([
      [
        "pr",
        "list",
        "--repo",
        "me/app",
        "--state",
        "open",
        "--limit",
        "200",
        "--json",
        "number,title,headRefName,isCrossRepository",
      ],
    ]);
    expect(gitCalls().filter((call) => call.includes("fetch"))).toStrictEqual([
      ["git", "-C", app, "fetch", "--prune", "origin"],
    ]);
  });

  it("gives the contract fixtures offline and when gh fails, and warns when the fetch fails", async () => {
    const { app, bare } = await appWithX();
    await expect(
      repo.cli("branches", "--repo", app, "--offline")
    ).resolves.toMatchObject({
      json: contract("branches-offline", { repo: app }),
    });
    expect(gitCalls().some((call) => call.includes("fetch"))).toBeFalsy();
    await useGithubOrigin(repo, app, bare);
    fakeTool("gh", () => ({ status: 1, stderr: "fake gh: no fixture\n" }));
    const worktree = path.join(wtRoot(repo), "app", "x");
    await repo.git("-C", app, "worktree", "add", "-q", worktree, "x");
    await expect(repo.cli("branches", "--repo", app)).resolves.toMatchObject({
      json: contract("branches-pr-list-failed", { repo: app, worktree }),
    });
    failGit((args) => args.includes("fetch"), "no network\n");
    const run = await repo.cli("branches", "--repo", app, "--offline");
    expect(run.json).toMatchObject({ warnings: [] });
  });

  it("warns for a failed fetch, and lists local branches newest first without an origin", async () => {
    failGit((args) => args.includes("fetch"), " no network \n");
    await expect(
      repo.cli("branches", "--repo", repo.root)
    ).resolves.toMatchObject({
      json: {
        branches: ["main"],
        prs: [],
        warnings: ["fetch failed: no network"],
      },
    });
    await repo.git("remote", "remove", "origin");
    await repo.git("tag", "v1");
    await repo.git("switch", "-q", "-c", "new");
    await datedCommit(repo, repo.root, "2030-01-01T00:00:00Z");
    const run = await repo.cli("branches", "--repo", repo.root);
    expect(run.json).toMatchObject({
      branches: ["new", "main"],
      default: "new",
      warnings: [],
    });
  });

  it("tells tern-managed worktrees from omp-owned ones in the omp root", async () => {
    const root = useOmpRoot(repo);
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "t",
      path.join(root, "repo", "t")
    );
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "o",
      path.join(root, "o", "deep")
    );
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "e",
      path.join(repo.home, "else")
    );
    const run = await repo.cli("branches", "--repo", repo.root, "--offline");
    expect(run.json).toMatchObject({
      branches: ["e", "main", "o", "t"],
      worktrees: [
        { kind: null, main: true, managed: false, owner: null },
        { branch: "e", kind: "linked", managed: false, owner: null },
        { branch: "o", managed: false, owner: "omp" },
        { branch: "t", managed: true, owner: "tern" },
      ],
    });
  });

  it.each([
    [[], "bad_args", "branches needs --repo <dir>"],
    [["--repo", "/"], "not_a_repo", "/ is not in a git repository"],
  ])("refuses %j", async (args, code, message) => {
    await expect(repo.cli("branches", ...args)).resolves.toMatchObject(
      failed(code, message)
    );
  });

  it("fails with git_failed when git cannot list the branches", async () => {
    failGit((args) => args.includes("for-each-ref"), "broken refs");
    await expect(
      repo.cli("branches", "--repo", repo.root, "--offline")
    ).resolves.toMatchObject(failed("git_failed", "broken refs"));
  });
});

describe("branches and list with ovnfs checkouts", () => {
  const repo = useRepo("checkout");

  const checkout = () =>
    path.join(path.dirname(repo.home), "ovnfs", "mount", "repo-feature");

  const addCheckout = async (name: string, source = repo.root) =>
    await ovnfsNew(
      gitRunner("git", () => process.env),
      path.join(path.dirname(repo.home), "ovnfs"),
      source,
      name,
      "HEAD"
    );

  const useReversedOvnfs = () => {
    fakeOvnfs(repo);

    const fake = harnessState.fakes.get("ovnfs");
    const handler: Handler = fake ? fake.handler : () => ({});

    fakeTool("ovnfs", async (args, cwd, stdin) => {
      const answer = await handler(args, cwd, stdin);

      if (args[0] !== "ls") {
        return answer;
      }

      // SAFETY: the fake ovnfs prints `{ checkouts, snapshots }` for `ls --json`.
      const listed = JSON.parse(answer.stdout ?? "") as {
        checkouts: unknown[];
      };

      return {
        stdout: JSON.stringify({
          ...listed,
          checkouts: listed.checkouts.toReversed(),
        }),
      };
    });
  };

  it("lists the managed checkouts after the worktrees, sorted by path, and adds the branch that only a checkout holds", async () => {
    useReversedOvnfs();
    const base = path.dirname(repo.root);
    await repo.git("clone", "-q", repo.root, path.join(base, "other"));
    await repo.git("clone", "-q", repo.root, path.join(base, "third"));
    const first = await addCheckout("repo-aaa");
    const other = await addCheckout("other-x", path.join(base, "other"));
    await addCheckout("zzz", path.join(base, "third"));
    const detached = await addCheckout("repo-bbb");
    await repo.git("-C", detached, "switch", "-q", "--detach");
    await repo.git("-C", first, "switch", "-q", "main");
    await datedCommit(repo, first, "2031-01-01T00:00:00Z");
    await datedCommit(repo, checkout(), "2030-01-01T00:00:00Z");
    const branches = await repo.cli("branches", "--repo", checkout());
    expect(branches.json).toMatchObject({
      branches: ["feature", "main"],
      repo: repo.root,
      worktrees: [
        { main: true },
        { branch: "main", kind: "checkout", main: false, path: first },
        { branch: null, kind: "checkout", path: detached },
        {
          branch: "feature",
          kind: "checkout",
          managed: true,
          owner: "tern",
          path: checkout(),
        },
      ],
    });
    spawned().length = 0;
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: {
        worktrees: [
          { path: other },
          { path: first },
          { path: detached },
          { path: checkout() },
        ],
      },
    });
    expect(
      gitCalls().filter((call) => call.includes(path.join(base, "third")))
    ).toStrictEqual([]);
    await expect(repo.cli("list", "--repo", repo.root)).resolves.toMatchObject({
      json: {
        worktrees: [{ path: first }, { path: detached }, { path: checkout() }],
      },
    });
  });

  it("lists the checkouts with one ovnfs ls and one ovnfs status", async () => {
    const ovnfs = fakeOvnfs(repo);
    const feat = path.join(wtRoot(repo), "repo", "feat");
    await repo.git("worktree", "add", "-q", "-b", "feat", feat);
    await repo.git("-C", checkout(), "switch", "-q", "-c", "fix");
    writeFileSync(path.join(checkout(), "new.txt"), "");
    const run = await repo.cli("list", "--repo", checkout());
    expect(run.json).toStrictEqual(
      contract("list-all-checkout", {
        feat,
        checkout: checkout(),
        checkoutRoot: path.dirname(checkout()),
        repo: repo.root,
        root: wtRoot(repo),
      })
    );
    expect(ovnfs.calls.map(([verb]) => verb)).toStrictEqual(["ls", "status"]);
  });

  it("warns when ovnfs status fails and takes the folder of the first checkout", async () => {
    fakeOvnfs(repo, "status");
    const run = await repo.cli("list");
    expect(run.json).toMatchObject({
      checkoutRoot: path.dirname(checkout()),
      warnings: ["ovnfs status failed: fake ovnfs: status failed"],
    });
  });

  it("leaves out a checkout whose source is gone and runs no ovnfs with checkout linked", async () => {
    fakeOvnfs(repo);
    rmSync(path.join(repo.root, ".git"), { force: true, recursive: true });
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: { worktrees: [] },
    });
    await expect(repo.cli("resolve", checkout())).resolves.toMatchObject({
      json: { repos: [{ root: null }] },
    });
    repo.config({ checkout: "linked" });
    const ovnfs = fakeOvnfs(repo);
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: { checkoutRoot: null, worktrees: [] },
    });
    expect(ovnfs.calls).toStrictEqual([]);
  });

  it("fails with ovnfs_failed when ovnfs ls fails", async () => {
    fakeOvnfs(repo, "ls");
    const expected = failed("ovnfs_failed", "fake ovnfs: ls failed");
    await expect(repo.cli("list")).resolves.toMatchObject(expected);
    await expect(
      repo.cli("branches", "--repo", repo.root)
    ).resolves.toMatchObject(expected);
    await expect(repo.cli("resolve", repo.root)).resolves.toMatchObject(
      expected
    );
  });
});

describe("list", () => {
  const repo = useRepo("plain");

  it("gives the contract fixture with --all in the omp root, with one git process for each worktree", async () => {
    const root = useOmpRoot(repo);
    const app = await cloneApp(repo, repo.root);
    const feat = path.join(root, "app", "feat");
    const omp = path.join(root, "a-omp", "y", "z");
    await repo.git("-C", app, "worktree", "add", "-q", "-b", "feat", feat);
    await repo.git("-C", app, "worktree", "add", "-q", "--detach", omp);
    await repo.git(
      "-C",
      app,
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(root, "app", "feat", "inside")
    );
    await repo.git(
      "-C",
      app,
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(root, ".pool", "app")
    );
    await repo.git(
      "clone",
      "-q",
      repo.root,
      path.join(root, "app", "main-clone")
    );

    for (const file of ["a.txt", "src/b.txt"]) {
      writeFileSync(path.join(feat, file), "");
    }

    spawned().length = 0;
    const run = await repo.cli("list", "--all");
    expect(run.json).toStrictEqual(
      contract("list-all", { feat, omp, root, repo: app })
    );
    expect(gitCalls()).toHaveLength(2);
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: { worktrees: [{ path: feat }] },
    });
  });

  it("lists only the managed worktrees of --repo, and none when the root is missing", async () => {
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: { root: wtRoot(repo), worktrees: [] },
    });
    const other = path.join(path.dirname(repo.root), "other", "repo");
    await repo.git("clone", "-q", repo.root, other);
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "a",
      path.join(wtRoot(repo), "repo", "a")
    );
    await repo.git(
      "-C",
      other,
      "worktree",
      "add",
      "-q",
      "-b",
      "b",
      path.join(wtRoot(repo), "repo", "b")
    );
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "c",
      path.join(wtRoot(repo), "c")
    );
    await repo.git(
      "worktree",
      "add",
      "-q",
      "-b",
      "d",
      path.join(wtRoot(repo), "repo", "C")
    );
    spawned().length = 0;
    const all = await repo.cli("list", "--all");
    expect(all.json).toMatchObject({
      worktrees: [
        { branch: "a" },
        { branch: "b", repo: other },
        { branch: "d" },
      ],
    });
    expect(gitCalls()).toHaveLength(3);
    const zz = path.join(path.dirname(repo.root), "zz");
    await repo.git("clone", "-q", repo.root, zz);
    await repo.git(
      "-C",
      zz,
      "worktree",
      "add",
      "-q",
      "-b",
      "z",
      path.join(wtRoot(repo), "zz", "z")
    );
    spawned().length = 0;
    const run = await repo.cli("list", "--repo", repo.root);
    expect(run.json).toMatchObject({
      worktrees: [{ branch: "a", repo: repo.root }, { branch: "d" }],
    });
    expect(gitCalls()).toHaveLength(4);
  });

  it("gives no checkout root when ovnfs status fails and lists no checkout", async () => {
    fakeOvnfs(repo, "status");
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: {
        checkoutRoot: null,
        warnings: ["ovnfs status failed: fake ovnfs: status failed"],
      },
    });
  });

  it("keeps a worktree whose changes git cannot count, with a warning", async () => {
    const dir = path.join(wtRoot(repo), "repo", "a");
    await repo.git("worktree", "add", "-q", "-b", "a", dir);
    failGit(
      (args) => args.includes("--ignore-submodules=none"),
      "broken sub\n"
    );
    await expect(repo.cli("list")).resolves.toMatchObject({
      json: {
        warnings: [`changed files not counted in ${dir}: broken sub`],
        worktrees: [{ branch: "a", changed: 0 }],
      },
    });
  });

  it.each([
    [["--repo", "/"], "not_a_repo", "/ is not in a git repository"],
    [["--nope"], "bad_args", "Unknown option '--nope'"],
  ])("refuses %j", async (args, code, message) => {
    await expect(repo.cli("list", ...args)).resolves.toMatchObject(
      failed(code, message)
    );
  });
});
