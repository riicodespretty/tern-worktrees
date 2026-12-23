import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { exec } from "@test/harness/global-setup.ts";
import { contract, useGithubOrigin, useRepo } from "@test/harness/repo.ts";
import { background, failGit, spawned } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { gatherCreate } from "@/commands/create/facts.ts";
import { planCreate } from "@/commands/create/plan.ts";
import { loadConfig } from "@/config/config.ts";
import { runPlan } from "@/core/plan.ts";

const TERN_WT = path.resolve(import.meta.dirname, "../../../../bin/tern-wt");

const failed = (code: string, message: string, extra = {}) => ({
  code: 1,
  json: { error: { code, message, ...extra } },
});

const modeOf = (dir: string) => statSync(dir).mode.toString(8).slice(-3);

const gitCalls = (word: string) =>
  spawned().filter((call) => call[0] === "git" && call.includes(word));

describe("create", () => {
  const repo = useRepo("origin");
  const wtRoot = () => path.join(repo.home, "tern-wt", "worktrees");
  const wt = (slug: string) => path.join(wtRoot(), "repo", slug);
  const pool = () => path.join(wtRoot(), ".pool", "repo");

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...args);

  const at = async (dir: string, ...args: string[]) => {
    const out = await repo.git("-C", dir, ...args);

    return out.trim();
  };

  const branchOf = async (dir: string) => {
    const head = await at(dir, "rev-parse", "--abbrev-ref", "HEAD");
    const upstream = `--format=%(upstream:short)`;

    return {
      commit: await at(dir, "rev-parse", "HEAD"),
      upstream: await at(dir, "for-each-ref", upstream, `refs/heads/${head}`),
      head,
    };
  };

  const warmed = () => [
    ["sh", "-c", `('${TERN_WT}' 'warm' '--repo' '${repo.root}')`],
  ];

  const created = (branch: string, slug: string) =>
    contract("create-created", {
      branch,
      repo: repo.root,
      worktree: wt(slug),
    });

  const pushOnly = async (branch: string) => {
    await repo.git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
    await repo.git("update-ref", "-d", `refs/remotes/origin/${branch}`);
  };

  const pushCommit = async () => {
    await repo.git("commit", "-q", "--allow-empty", "-m", "next");
    await repo.git("push", "-q", "origin", "main");
  };

  const fetchedAgo = async (ms: number) => {
    const file = path.join(repo.root, ".git", "FETCH_HEAD");
    await repo.git("fetch", "-q", "origin");
    const time = new Date(Date.now() - ms);
    utimesSync(file, time, time);
  };

  it.each([
    ["a local branch", "local", [], "", "local"],
    [
      "a branch only on origin",
      "feature/x",
      [],
      "origin/feature/x",
      "origin/feature/x",
    ],
    ["a new branch", "fresh", ["--new"], "origin/main", "origin/main"],
  ])(
    "makes the worktree of %s with the upstream of git worktree add, starts warm, then reuses it",
    async (_name, branch, flags, upstream, start) => {
      rmSync(path.join(repo.home, "tern-wt"), { recursive: true });
      await repo.git("branch", "local", "HEAD");
      await pushCommit();
      await pushOnly("feature/x");
      await repo.git("reset", "-q", "--hard", "HEAD~");

      await expect(create("--branch", branch, ...flags)).resolves.toMatchObject(
        {
          code: 0,
          json: created(branch, branch.replace("/", "-")),
        }
      );
      expect(background()).toStrictEqual(warmed());

      const dir = wt(branch.replace("/", "-"));

      await expect(branchOf(dir)).resolves.toStrictEqual({
        commit: await at(repo.root, "rev-parse", start),
        head: branch,
        upstream,
      });
      await expect(create("--branch", branch)).resolves.toMatchObject({
        json: { path: dir, status: "reused" },
      });
      expect(modeOf(path.join(repo.home, "tern-wt"))).toBe("700");
    }
  );

  it.each([
    ["missing", null, 1, false],
    ["1 s old", 1000, 0, false],
    ["missing, with the GitHub SSH origin", null, 1, true],
    ["1 s old, from a fetch of the GitHub SSH origin", 1000, 0, true],
  ])(
    "counts the fetches with prune when FETCH_HEAD is %s",
    async (_name, age, count, github) => {
      if (github) {
        await useGithubOrigin(repo);
      }

      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });

      if (age !== null) {
        await fetchedAgo(age);
      }

      await repo.git("branch", "feature");
      await create("--branch", "feature");
      vi.useRealTimers();

      expect(gitCalls("for-each-ref")).toHaveLength(count + 1);
      expect(gitCalls("fetch")).toStrictEqual(
        Array.from({ length: count }, () => [
          "git",
          "-C",
          repo.root,
          "fetch",
          "--prune",
          "origin",
        ])
      );
    }
  );

  it("starts a new branch at the branch of origin/HEAD, and without origin/HEAD at the branch of the main checkout", async () => {
    await repo.git("switch", "-q", "-c", "side");
    await repo.git("commit", "-q", "--allow-empty", "-m", "side");
    await repo.git("push", "-q", "origin", "side");
    await create("--branch", "n", "--new");

    await expect(branchOf(wt("n"))).resolves.toMatchObject({
      upstream: "origin/main",
    });

    await repo.git("config", "remote.origin.followRemoteHEAD", "never");
    await repo.git("remote", "set-head", "origin", "-d");
    await create("--branch", "m", "--new");

    await expect(branchOf(wt("m"))).resolves.toMatchObject({
      upstream: "origin/side",
    });
  });

  it("warns when the fetch fails and goes on", async () => {
    await repo.git("remote", "set-url", "origin", path.join(repo.home, "none"));
    await repo.git("branch", "feature");

    await expect(create("--branch", "feature")).resolves.toMatchObject({
      json: {
        status: "created",
        warnings: [expect.stringMatching(/^fetch failed: /u)],
      },
    });
  });

  it("claims a pool worktree at an older commit", async () => {
    await repo.cli("warm", "--repo", repo.root);
    await pushCommit();
    spawned().length = 0;

    await expect(create("--branch", "p", "--new")).resolves.toMatchObject({
      json: created("p", "p"),
    });
    expect(gitCalls("move")).toStrictEqual([
      ["git", "-C", repo.root, "worktree", "move", pool(), wt("p")],
    ]);
    expect(gitCalls("add")).toStrictEqual([]);
    await expect(branchOf(wt("p"))).resolves.toStrictEqual({
      commit: await at(repo.root, "rev-parse", "origin/main"),
      head: "p",
      upstream: "origin/main",
    });
    expect(existsSync(pool())).toBeFalsy();
  });

  it.for([
    ["a new branch", "p", ["--new"], "origin/main", "files", 0],
    [
      "a branch only on origin",
      "feature/x",
      [],
      "origin/feature/x",
      "files",
      0,
    ],
    ["a new branch", "p", ["--new"], "origin/main", "reftable", 1],
  ] satisfies [string, string, string[], string, string, number][])(
    "claims a pool at the start commit of %s with no switch and the %s ref format, gives the upstream of git switch, and asks git for the pool HEAD only when its file names a ref",
    async ([, branch, flags, upstream, format, headReads], { skip }) => {
      if (format === "reftable") {
        const migrated = await repo
          .git("refs", "migrate", "--ref-format=reftable")
          .then(() => true)
          .catch(() => false);

        skip(!migrated, "git cannot use the reftable ref format");
      }

      await repo.git("push", "-q", "origin", "HEAD:refs/heads/feature/x");
      await repo.cli("warm", "--repo", repo.root);
      spawned().length = 0;
      await create("--branch", branch, ...flags);

      expect({
        branch: await branchOf(wt(branch.replace("/", "-"))),
        headReads: spawned().filter(
          (call) => call[2] === pool() && call.includes("--verify")
        ).length,
        poolLeft: existsSync(pool()),
        switches: gitCalls("switch"),
      }).toStrictEqual({
        headReads,
        branch: {
          commit: await at(repo.root, "rev-parse", upstream),
          head: branch,
          upstream,
        },
        poolLeft: false,
        switches: [],
      });
    }
  );

  it("adds with git while a warm writes the pool and its HEAD is not there yet", async () => {
    await repo.cli("warm", "--repo", repo.root);
    rmSync(path.join(await at(pool(), "rev-parse", "--git-dir"), "HEAD"));

    await expect(create("--branch", "n", "--new")).resolves.toMatchObject({
      json: created("n", "n"),
    });
    await expect(at(wt("n"), "status", "--porcelain")).resolves.toBe("");
  });

  it("leaves the background warm after a claim, which makes the pool again", async () => {
    await repo.cli("warm", "--repo", repo.root);
    await create("--branch", "p", "--new");

    expect(background()).toStrictEqual(warmed());
    await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject({
      json: { reason: "created", warmed: pool() },
    });
  });

  it.each([
    ["the move fails", "move", "ready"],
    ["the branch step fails", "symbolic-ref", "created"],
    ["the switch of an older pool fails", "switch", "created"],
    ["warm holds the worktree lock", "lock", "ready"],
  ])(
    "falls back to git worktree add when %s, and the next warm gives %s",
    async (_name, word, reason) => {
      await repo.cli("warm", "--repo", repo.root);

      if (word === "switch") {
        await pushCommit();
      }

      if (word === "lock") {
        await repo.git("worktree", "lock", pool());
      } else {
        failGit((args) => args.includes(word), `fatal: ${word} refused`);
      }

      await expect(create("--branch", "p", "--new")).resolves.toMatchObject({
        json: created("p", "p"),
      });
      await expect(
        at(wt("p"), "rev-parse", "--abbrev-ref", "HEAD")
      ).resolves.toBe("p");
      await expect(
        repo.cli("warm", "--repo", repo.root)
      ).resolves.toMatchObject({ json: { reason } });
    }
  );

  it("adds with git when the pool folder is not a worktree, and warm refuses that folder", async () => {
    mkdirSync(pool(), { recursive: true });
    writeFileSync(path.join(pool(), "x"), "");

    await expect(create("--branch", "p", "--new")).resolves.toMatchObject({
      json: created("p", "p"),
    });
    expect(gitCalls("move")).toStrictEqual([]);
    await expect(repo.cli("warm", "--repo", repo.root)).resolves.toMatchObject(
      failed(
        "path_conflict",
        `${pool()} exists and is not the pool worktree of ${repo.root}`,
        {
          path: pool(),
        }
      )
    );
  });

  it("adds with git when the pool folder is not a worktree and the current folder holds a null/HEAD file", async () => {
    mkdirSync(pool(), { recursive: true });
    mkdirSync(path.join(repo.home, "null"));
    writeFileSync(
      path.join(repo.home, "null", "HEAD"),
      `${await at(repo.root, "rev-parse", "HEAD")}\n`
    );
    const trace = path.join(repo.home, "trace");

    const result = await exec(
      "tern-wt",
      ["create", "--repo", repo.root, "--no-tab", "--branch", "p", "--new"],
      { cwd: repo.home, env: { ...process.env, GIT_TRACE: trace } }
    );

    const json: unknown = JSON.parse(result.stdout);

    expect({ json }).toMatchObject({
      json: created("p", "p"),
    });
    expect(readFileSync(trace, "utf-8")).not.toContain("worktree move");
  });

  it("starts no warm and no ps with the key pool false", async () => {
    repo.config({ pool: false });
    await create("--branch", "p", "--new");

    expect(background()).toStrictEqual([]);
    expect(spawned().filter(([name]) => name === "ps")).toStrictEqual([]);
  });

  it("reuses the main checkout and refuses a worktree elsewhere without --relocate", async () => {
    await expect(create("--branch", "main")).resolves.toMatchObject({
      json: { kind: null, owner: "main", path: repo.root, status: "reused" },
    });

    const elsewhere = path.join(repo.home, "elsewhere");
    await repo.git("worktree", "add", "-q", "-b", "e", elsewhere);

    await expect(create("--branch", "e")).resolves.toMatchObject({
      json: contract("create-elsewhere", {
        branch: "e",
        existing: elsewhere,
        target: wt("e"),
      }),
    });
    await expect(create("--branch", "e", "--relocate")).resolves.toMatchObject({
      json: { path: wt("e"), status: "relocated" },
    });
    expect(existsSync(elsewhere)).toBeFalsy();
  });

  it("removes the record of a worktree whose folder is gone, then adds the worktree", async () => {
    const gone = path.join(repo.home, "gone");
    await repo.git("worktree", "add", "-q", "-b", "g", gone);
    rmSync(gone, { recursive: true });

    await expect(create("--branch", "g")).resolves.toMatchObject({
      json: created("g", "g"),
    });
    expect(gitCalls("remove")).toStrictEqual([
      ["git", "-C", repo.root, "worktree", "remove", gone],
    ]);
  });

  it.each([
    [["--branch", "x"], "--repo is required", false],
    [[], "pass one of --branch, --pr or --issue", true],
    [
      ["--branch", "x", "--pr", "1"],
      "pass one of --branch, --pr or --issue",
      true,
    ],
    [["--pr", "1", "--new"], "--new does not apply to --pr", true],
    [["--pr", "01"], "bad pull request number 01", true],
    [["--pr", "1x"], "bad pull request number 1x", true],
    [["--pr", "12"], "--pr needs a GitHub origin", true],
    [["--branch", "a..b"], "bad branch name a..b", true],
  ])("refuses %j with bad_args", async (args, message, withRepo) => {
    const run = withRepo ? create(...args) : repo.cli("create", ...args);

    await expect(run).resolves.toMatchObject(failed("bad_args", message));
  });

  it("refuses a taken path, a folder outside a repository and a failed worktree list", async () => {
    mkdirSync(wt("taken"), { recursive: true });

    await expect(create("--branch", "taken", "--new")).resolves.toMatchObject(
      failed(
        "path_conflict",
        `${wt("taken")} exists and is not the worktree of taken`,
        {
          path: wt("taken"),
        }
      )
    );

    const outside = path.dirname(repo.root);

    await expect(
      repo.cli("create", "--repo", outside, "--branch", "x")
    ).resolves.toMatchObject(
      failed("not_a_repo", `${outside} is not in a git repository`)
    );

    failGit((args) => args.includes("list"), "fatal: no list\n");

    await expect(create("--branch", "x", "--new")).resolves.toMatchObject(
      failed("git_failed", "fatal: no list")
    );
  });
});

describe("create without origin", () => {
  const repo = useRepo("plain");

  it("starts a new branch at the current branch, fetches nothing, and refuses a git folder elsewhere", async () => {
    await repo.git("switch", "-q", "-c", "base");

    const run = await repo.cli(
      "create",
      "--repo",
      repo.root,
      "--branch",
      "n",
      "--new",
      "--no-tab"
    );

    expect(run.json).toMatchObject({ branch: "n", status: "created" });
    expect(
      spawned().filter((call) =>
        ["fetch", "--show-current", "--get"].some((word) => call.includes(word))
      )
    ).toStrictEqual([]);

    const dir = path.join(repo.home, "tern-wt", "worktrees", "repo", "n");

    await expect(repo.git("-C", dir, "rev-parse", "HEAD")).resolves.toBe(
      await repo.git("rev-parse", "base")
    );

    const sep = path.join(repo.home, "sep");
    const meta = path.join(repo.home, "meta");
    await repo.git("init", "-q", "--separate-git-dir", meta, sep);
    await repo.git("-C", sep, "commit", "-q", "--allow-empty", "-m", "i");

    await expect(
      repo.cli("create", "--repo", sep, "--branch", "s", "--new", "--no-tab")
    ).resolves.toMatchObject(
      failed(
        "not_managed",
        `${sep} keeps its git folder at ${meta}, so tern-wt could not find a linked worktree of it again`
      )
    );
  });

  it("refuses a new branch when the main checkout has a detached HEAD and no origin", async () => {
    await repo.git("switch", "-q", "--detach");

    await expect(
      repo.cli(
        "create",
        "--repo",
        repo.root,
        "--branch",
        "d",
        "--new",
        "--no-tab"
      )
    ).resolves.toMatchObject(failed("git_failed", "fatal: invalid reference:"));
  });
});

describe("create with submodules", () => {
  const repo = useRepo("submodule");

  it("updates the submodules of the new worktree and keeps no pool", async () => {
    await repo.cli(
      "create",
      "--repo",
      repo.root,
      "--branch",
      "s",
      "--new",
      "--no-tab"
    );
    const dir = path.join(repo.home, "tern-wt", "worktrees", "repo", "s");

    expect(existsSync(path.join(dir, "sub", "lib.txt"))).toBeTruthy();
    expect(background()).toStrictEqual([]);
  });
});

describe("create: a claim after the start moved", () => {
  const repo = useRepo("origin");

  it("gives a clean worktree at the new start when the start moves after the facts of a claim", async () => {
    await repo.cli("warm", "--repo", repo.root);
    const config = loadConfig();
    const source = { branch: "n", isNew: true };

    const facts = await gatherCreate(
      { repo: repo.root, source },
      config,
      async () => await Promise.resolve([])
    );

    writeFileSync(path.join(repo.root, "moved.txt"), "moved\n");
    await repo.git("add", "moved.txt");
    await repo.git("commit", "-q", "-m", "moved");
    await repo.git("push", "-q", "origin", "main");
    const created = planCreate({ relocate: false }, config, facts);

    if (created.via !== "git") {
      throw new Error(`a plan of ${created.via}`);
    }

    mkdirSync(path.dirname(facts.target.path), { recursive: true });

    await expect(runPlan(created.plan)).resolves.toMatchObject({
      used: "fallback",
    });

    const dir = facts.target.path;

    await expect(repo.git("-C", dir, "status", "--porcelain")).resolves.toBe(
      ""
    );
    await expect(repo.git("-C", dir, "rev-parse", "HEAD")).resolves.toBe(
      await repo.git("rev-parse", "origin/main")
    );
  });
});
