import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { contract, useGithubOrigin, useRepo } from "@test/harness/repo.ts";
import {
  background,
  failGit,
  fakeTool,
  settle,
  spawned,
} from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  BRANCH,
  failed,
  gitCalls,
  gitVerbs,
  notMerged,
  useWorktrees,
} from "@/commands/remove/test/linked.fixture.ts";
import type { Override } from "@/commands/remove/test/linked.fixture.ts";

const leave = async () => await Promise.resolve("");

const write = (dir: string, file: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), "x\n");
};

describe("remove of a linked worktree", () => {
  const repo = useRepo("origin");

  const { add, commitIn, hasBranch, listed, removed, root, trash, wt } =
    useWorktrees(repo);

  const remove = async (...args: string[]) => {
    const run = await repo.cli("remove", ...args, "--keep-tab");

    return run.json;
  };

  it("moves a merged worktree to the trash with no network, deletes its branch, and leaves the folder to the background", async () => {
    const dir = await add();
    const removal = await remove(dir);
    const [entry] = readdirSync(trash());
    const worktrees = await listed();

    expect({
      entry: existsSync(path.join(trash(), entry, "README.md")),
      gone: existsSync(dir),
      listed: worktrees.length,
      result: removal,
      sweeps: background().flat().join(" ").split("--git-dir").length - 1,
      verbs: gitVerbs(),
    }).toStrictEqual({
      entry: true,
      gone: false,
      listed: 2,
      result: removed(),
      sweeps: 1,
      verbs: [
        "branch",
        "ls-files",
        "ls-files",
        "ls-files",
        "merge-base",
        "remote",
        "rev-parse",
        "rev-parse",
        "status",
        "status",
        "symbolic-ref",
        "update-ref",
        "worktree",
      ],
    });

    await settle();

    expect({
      listed: await listed(),
      trash: readdirSync(trash()),
    }).toStrictEqual({
      listed: [`worktree ${repo.root}`],
      trash: [],
    });
  });

  it("keeps a branch that is not merged after one fetch, and deletes one that the fetch shows merged", async () => {
    const dir = await add();
    const tip = await commitIn(dir);
    const old = await repo.git("rev-parse", "origin/main");
    await repo.git("push", "-q", "origin", `${tip}:refs/heads/main`);
    await repo.git("update-ref", "refs/remotes/origin/main", old.trim());
    await repo.git("update-ref", "refs/remotes/origin/stale", old.trim());

    await expect(remove(dir)).resolves.toMatchObject(removed());
    expect(gitCalls("fetch")).toHaveLength(1);

    await repo.git("worktree", "add", "-q", "-b", BRANCH, wt());
    await commitIn(wt(), "more");

    await expect(remove(wt())).resolves.toMatchObject(removed(notMerged()));
    await expect(hasBranch()).resolves.toBeTruthy();
    await expect(
      repo.git("rev-parse", "--verify", "-q", "refs/remotes/origin/stale")
    ).resolves.toBe(`${old.trim()}\n`);
  });

  it("keeps the local merge check when the fetch fails, with its warning", async () => {
    const dir = await add();
    await commitIn(dir);
    failGit((args) => args.includes("fetch"), "fatal: offline\n");

    await expect(remove(dir)).resolves.toStrictEqual(
      removed(notMerged("fetch failed: fatal: offline"))
    );
    expect(gitCalls("merge-base")).toHaveLength(1);
  });

  it("moves a worktree with a detached HEAD to the trash, and keeps every branch", async () => {
    await repo.git("worktree", "add", "-q", "--detach", wt());
    const result = await remove(wt());

    expect({ result, trash: readdirSync(trash()).length }).toStrictEqual({
      result: contract("remove-detached", { repo: repo.root, worktree: wt() }),
      trash: 1,
    });
  });

  it("removes the real worktree for a symbolic link to it", async () => {
    const dir = await add();
    symlinkSync(dir, wt("alias"));

    await expect(remove(wt("alias"))).resolves.toStrictEqual(removed());
    expect(existsSync(dir)).toBeFalsy();
  });

  it.each([
    [
      "a merged pull request holds the tip",
      (tip: string) => ({ stdout: JSON.stringify([{ headRefOid: tip }]) }),
      {},
    ],
    ["no merged pull request holds it", () => ({ stdout: "[]" }), notMerged()],
    [
      "gh fails",
      () => ({ status: 1, stderr: "gh down\n" }),
      notMerged("merged PR check failed: gh down"),
    ],
  ])(
    "asks gh and the fetch at the same time when %s",
    async (_name, answer, over) => {
      await useGithubOrigin(repo);
      const dir = await add();
      const tip = await commitIn(dir);
      const gh = fakeTool("gh", () => answer(tip));

      await expect(remove(dir)).resolves.toStrictEqual(removed(over));
      expect(gh.calls).toStrictEqual([
        [
          "pr",
          "list",
          "--repo",
          "me/repo",
          `--head=${BRANCH}`,
          "--state",
          "merged",
          "--json",
          "headRefOid",
        ],
      ]);
    }
  );

  it("keeps the branch with each warning when the fetch fails and the default branch is unknown", async () => {
    await useGithubOrigin(repo);
    await repo.git("remote", "set-head", "origin", "-d");
    const dir = await add();
    failGit((args) => args.includes("fetch"), "fatal: offline\n");
    fakeTool("gh", () => ({ status: 1, stderr: "gh down\n" }));

    await expect(remove(dir)).resolves.toStrictEqual(
      removed(
        notMerged("fetch failed: fatal: offline", "merge check failed: gh down")
      )
    );
  });

  it.each([
    [
      "worktree",
      true,
      [],
      (worktree: string) =>
        contract("remove-kept-policy", { repo: repo.root, worktree }),
    ],
    ["worktree+branch", false, ["--verify"], () => removed()],
  ])(
    "applies the policy %s with no merge check, and reads the branch tip only to delete it",
    async (teardown, kept, reads, expected) => {
      repo.config({ teardown });
      const dir = await add();
      await commitIn(dir);

      await expect(remove(dir)).resolves.toStrictEqual(expected(dir));
      await expect(hasBranch()).resolves.toBe(kept);
      expect(
        ["merge-base", "symbolic-ref", "--verify"].filter(
          (word) => gitCalls(word).length > 0
        )
      ).toStrictEqual(reads);
    }
  );

  const moveRemoteHead = async () => {
    const url = await repo.git("remote", "get-url", "origin");
    await repo.git("-C", url.trim(), "symbolic-ref", "HEAD", "refs/heads/dev");
    await repo.git("config", "remote.origin.followRemoteHEAD", "always");
  };

  const dropOriginHead = async () => {
    await repo.git("remote", "set-head", "origin", "-d");
    await repo.git("switch", "-q", "-c", "dev");
  };

  it.for([
    ["into main, with no origin/HEAD, on dev", dropOriginHead, "main", {}],
    [
      "into dev, with no origin/HEAD, on dev",
      dropOriginHead,
      "dev",
      notMerged(),
    ],
    ["into dev, where the fetch moves origin/HEAD", moveRemoteHead, "dev", {}],
  ] satisfies [string, () => Promise<void>, string, Override][])(
    "reads the default branch after the fetch for a branch merged %s, as git 2.48 or later sets origin/HEAD",
    async ([, arrange, into, over], { skip }) => {
      const version = await repo.git("version");
      const [major, minor] = (version.match(/\d+/gu) ?? []).map(Number);
      skip(
        major * 100 + minor < 248,
        "git sets origin/HEAD on fetch from 2.48"
      );
      await arrange();
      const tip = await commitIn(await add());
      await repo.git("push", "-q", "origin", `${tip}:refs/heads/${into}`);
      await repo.git("update-ref", `refs/remotes/origin/${into}`, tip);

      await expect(remove(wt())).resolves.toStrictEqual(removed(over));
    }
  );

  it("removes a worktree on an unborn branch with git worktree remove, and gives its branch as not merged", async () => {
    await repo.git("worktree", "add", "-q", "--orphan", "-b", BRANCH, wt());
    const result = await remove(wt());

    expect({
      exists: existsSync(wt()),
      mergeChecks: gitCalls("merge-base").length,
      result,
    }).toStrictEqual({
      exists: false,
      mergeChecks: 1,
      result: removed(notMerged()),
    });
  });

  it("gives not_deleted with the reason of git when git refuses to delete the branch", async () => {
    const dir = await add();
    failGit((args) => args.includes("-D"), "error: refused\n");

    await expect(remove(dir)).resolves.toStrictEqual(
      removed({
        branchDeleted: false,
        branchKept: "not_deleted",
        warnings: [`branch ${BRANCH} not deleted: error: refused`],
      })
    );
  });

  it("refuses work to lose, leaves the worktree as it is, and also refuses it in a dry run", async () => {
    const dir = await add();
    mkdirSync(path.join(repo.root, ".git", "info"), { recursive: true });
    writeFileSync(path.join(repo.root, ".git", "info", "exclude"), ".env\n");
    writeFileSync(path.join(dir, "junk.txt"), "x");
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");

    const refusal = contract("remove-dirty", { worktree: dir });

    await expect(remove(dir)).resolves.toStrictEqual(refusal);
    await expect(remove(dir, "--dry-run")).resolves.toStrictEqual(refusal);

    const worktrees = await listed();

    expect({
      trash: existsSync(trash()),
      worktrees: worktrees.length,
    }).toStrictEqual({ trash: false, worktrees: 2 });
    await expect(hasBranch()).resolves.toBeTruthy();
  });

  it("refuses a changed tracked dot file, then a nested repository in a dot folder, and lists no untracked dot file", async () => {
    const dir = await add();

    const refusal = (...changes: string[]) =>
      failed("dirty_worktree", `${dir} has work that removing it would lose`, {
        changes,
        existing: dir,
        files: changes,
        hardToRebuild: [],
      });

    write(dir, ".foo");
    write(dir, "junk.txt");

    await expect(remove(dir)).resolves.toStrictEqual(refusal("?? junk.txt"));

    rmSync(path.join(dir, "junk.txt"));
    const nested = path.join(dir, ".tool-repo");
    await repo.git("init", "-q", nested);
    await commitIn(nested);

    await expect(remove(dir)).resolves.toStrictEqual(refusal("?? .tool-repo/"));

    rmSync(nested, { recursive: true });
    write(dir, ".gitignore");

    await expect(remove(dir)).resolves.toStrictEqual(refusal(" M .gitignore"));
    expect(existsSync(path.join(dir, ".foo"))).toBeTruthy();
  });

  it("removes build output, copies of files of the main checkout and the segments of the options file without --force", async () => {
    await useGithubOrigin(repo);
    repo.config({ rebuildable: { "Me/Repo": ["cache"] } });
    const dir = await add();
    mkdirSync(path.join(repo.root, ".git", "info"), { recursive: true });
    writeFileSync(
      path.join(repo.root, ".git", "info", "exclude"),
      "*.tsbuildinfo\n"
    );

    for (const [file, text] of [
      ["node_modules/a.log", "x"],
      ["cache/b.log", "x"],
      ["app.tsbuildinfo", "x"],
      ["copy.log", "same"],
    ]) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }

    writeFileSync(path.join(repo.root, "copy.log"), "same");

    await expect(remove(dir)).resolves.toMatchObject({ removed: dir });
  });

  const lock = async (dir: string) => await repo.git("worktree", "lock", dir);

  it.each([
    ["git removes it", leave, "--no-such-flag", 1, 0],
    ["git removes a locked one", lock, "--no-such-flag", 1, 0],
    ["git fails", leave, "--force", 1, 1],
    ["git leaves the folder", leave, "--force", 0, 1],
  ])(
    "--force removes work to lose and leaves no folder and no record when %s",
    async (_name, arrange, failing, status, prunes) => {
      const dir = await add();
      writeFileSync(path.join(dir, "junk.txt"), "x");
      await arrange(dir);
      failGit((args) => args.includes(failing), "error: busy\n", status);

      await expect(remove(dir, "--force")).resolves.toStrictEqual(removed());
      expect({
        gone: existsSync(dir),
        listed: await listed(),
        prunes: gitCalls("prune").length,
      }).toStrictEqual({
        gone: false,
        listed: [`worktree ${repo.root}`],
        prunes,
      });
    }
  );

  it("gives git_failed with the text of git for a locked worktree, and changes nothing", async () => {
    const dir = await add();
    await repo.git("worktree", "lock", "--reason", "kept", dir);
    const result = await repo.cli("remove", dir);

    expect(result).toMatchObject({
      code: 1,
      json: { error: { code: "git_failed" } },
    });
    expect(result.stderr).toMatch(
      /cannot remove a locked working tree, lock reason: kept/u
    );

    const head = await repo.git("-C", dir, "symbolic-ref", "HEAD");

    expect({
      head: head.trim(),
      trash: existsSync(trash()),
    }).toStrictEqual({
      head: `refs/heads/${BRANCH}`,
      trash: false,
    });
  });

  it("gives git_failed for a locked worktree with an untracked dot file, and keeps the file and the lock", async () => {
    const dir = await add();
    write(dir, ".foo");
    await lock(dir);

    await expect(remove(dir)).resolves.toMatchObject({
      error: { code: "git_failed" },
    });

    const worktrees = await repo.git("worktree", "list", "--porcelain");

    expect({
      file: existsSync(path.join(dir, ".foo")),
      locked: worktrees.includes("\nlocked"),
    }).toStrictEqual({ file: true, locked: true });
  });

  it("puts HEAD back and falls back to git worktree remove when git refuses the move", async () => {
    const dir = await add();
    failGit((args) => args.includes("move"), "fatal: different file system\n");

    await expect(remove(dir)).resolves.toStrictEqual(removed());
    await expect(listed()).resolves.toStrictEqual([`worktree ${repo.root}`]);

    await repo.git("worktree", "add", "-q", "-b", BRANCH, wt());
    failGit((args) => args.includes("remove"), "fatal: refused\n");

    await expect(remove(wt())).resolves.toMatchObject(
      failed("git_failed", "fatal: refused")
    );
    await expect(repo.git("-C", wt(), "symbolic-ref", "HEAD")).resolves.toBe(
      `refs/heads/${BRANCH}\n`
    );
  });

  it("gives the result of a dry run with no write, no network and no merge check", async () => {
    const dir = await add();
    await commitIn(dir);
    const before = await listed();

    await expect(remove(dir, "--dry-run")).resolves.toStrictEqual(
      removed({ branchDeleted: false, dryRun: true })
    );
    expect(
      spawned().filter(([, ...args]) =>
        ["fetch", "move", "update-ref", "-D", "remove", "merge-base"].some(
          (word) => args.includes(word)
        )
      )
    ).toStrictEqual([]);
    expect({ background: background(), listed: await listed() }).toStrictEqual({
      background: [],
      listed: before,
    });
  });

  it.each([
    [[], "bad_args", () => "remove needs one <path>"],
    [["a", "b"], "bad_args", () => "remove needs one <path>"],
  ])("refuses the arguments %j", async (args, code, message) => {
    await expect(remove(...args)).resolves.toMatchObject(
      failed(code, message())
    );
  });

  it("refuses each path that is not a managed linked worktree, also with --force", async () => {
    const dir = await add();
    mkdirSync(path.join(dir, "sub"));
    const main = path.join(root(), "main");
    await repo.git("init", "-q", main);
    const deep = path.join(root(), "other", "x", "y");
    await repo.git("worktree", "add", "-q", "--detach", deep);
    const outside = path.dirname(repo.root);
    const missing = path.join(root(), "repo", "gone");

    const results = await Promise.all(
      [path.join(dir, "sub"), main, deep, outside, missing].map(
        async (target) => await remove(target, "--force")
      )
    );

    expect(results).toStrictEqual([
      failed(
        "not_managed",
        `${path.join(dir, "sub")} is not the top directory of a linked worktree of ${repo.root}`
      ),
      failed(
        "not_managed",
        `${main} is not the top directory of a linked worktree of ${main}`
      ),
      failed(
        "not_managed",
        `${deep} is not ${path.join(root(), "repo", "<slug>")}`
      ),
      failed("not_managed", `${outside} is not under ${root()}`),
      failed("not_a_repo", `${missing} is not in a git repository`),
    ]);
  });

  it("refuses an omp-owned worktree in the omp worktree root", async () => {
    const ompRoot = path.join(repo.home, "omp-wt");
    vi.stubEnv("TERN_WT_HOME", "");
    fakeTool("omp", () => ({
      stdout: JSON.stringify({ "worktree.base": { value: ompRoot } }),
    }));
    const dir = path.join(ompRoot, "repo", "abc", "x");
    await repo.git("worktree", "add", "-q", "--detach", dir);

    await expect(remove(dir)).resolves.toMatchObject(
      failed(
        "not_managed",
        `${dir} is an omp-owned worktree, not ${path.join(ompRoot, "repo", "<slug>")}`
      )
    );
  });

  it("reads the options file before anything else", async () => {
    const dir = await add();
    writeFileSync(path.join(repo.home, "plugin-data", "config.json"), "{");

    await expect(remove(dir)).resolves.toMatchObject({
      error: { code: "config_invalid" },
    });

    rmSync(path.join(repo.home, "plugin-data", "config.json"));

    expect(existsSync(dir)).toBeTruthy();
  });
});

describe("remove of a linked worktree with a submodule", () => {
  const repo = useRepo("submodule");
  const { add, listed, removed } = useWorktrees(repo);

  it("removes it with git worktree remove and its --force retry, with no trash", async () => {
    const dir = await add();
    await repo.git("-C", dir, "submodule", "-q", "update", "--init");

    await expect(
      repo.cli("remove", dir, "--keep-tab").then((run) => run.json)
    ).resolves.toStrictEqual(
      removed(notMerged(expect.stringMatching(/^fetch failed: /u)))
    );
    expect(gitCalls("move")).toStrictEqual([]);
  });

  it.each([
    ["in an initialized submodule", true, "sub/.foo"],
    ["beside a submodule that is not initialized", false, ".foo"],
  ])(
    "removes a worktree with an untracked dot file %s",
    async (_name, initialized, file) => {
      const dir = await add();

      if (initialized) {
        await repo.git("-C", dir, "submodule", "-q", "update", "--init");
      }

      write(dir, file);

      const run = await repo.cli("remove", dir, "--keep-tab");

      expect(run.json).toMatchObject({ removed: dir });
      expect(existsSync(dir)).toBeFalsy();
      await expect(listed()).resolves.toStrictEqual([`worktree ${repo.root}`]);
    }
  );
});
