import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useGithubOrigin, useRepo } from "@test/harness/repo.ts";
import type { Repo } from "@test/harness/repo.ts";
import {
  background,
  failGit,
  fakeTool,
  settle,
  spawned,
} from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

interface Override {
  branchDeleted?: boolean;
  branchKept?: string | null;
  dryRun?: boolean;
  warnings?: string[];
}

const BRANCH = "feature/x";
const NOT_MERGED = `kept local branch ${BRANCH}: not merged`;

const failed = (code: string, message: string, extra = {}) => ({
  error: { code, message, ...extra },
});

const gitCalls = (word: string) =>
  spawned().filter((call) => call[0] === "git" && call.includes(word));

const useWorktrees = (repo: Repo) => {
  const root = () => path.join(repo.home, "tern-wt", "worktrees");
  const wt = (slug = "feature-x") => path.join(root(), "repo", slug);
  const trash = () => path.join(root(), ".trash");

  const add = async (...from: string[]) => {
    await repo.git("worktree", "add", "-q", "-b", BRANCH, wt(), ...from);

    return wt();
  };

  const commitIn = async (dir: string, message = "work") => {
    await repo.git("-C", dir, "commit", "-q", "--allow-empty", "-m", message);

    const head = await repo.git("-C", dir, "rev-parse", "HEAD");

    return head.trim();
  };

  const listed = async () => {
    const porcelain = await repo.git("worktree", "list", "--porcelain");

    return porcelain.split("\n").filter((line) => line.startsWith("worktree "));
  };

  const hasBranch = async () => {
    const branches = await repo.git("branch", "--list", BRANCH);

    return branches.trim() !== "";
  };

  const removed = (over: Override = {}) => ({
    branch: BRANCH,
    branchDeleted: true,
    branchKept: null,
    closedBlocks: [],
    removed: wt(),
    repo: repo.root,
    warnings: [],
    ...over,
  });

  return { add, commitIn, hasBranch, listed, removed, root, trash, wt };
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
    const result = await remove(dir);
    const [entry] = readdirSync(trash());
    const worktrees = await listed();

    expect({
      entry: existsSync(path.join(trash(), entry, "README.md")),
      fetches: gitCalls("fetch"),
      gone: existsSync(dir),
      listed: worktrees.length,
      result,
    }).toStrictEqual({
      entry: true,
      fetches: [],
      gone: false,
      listed: 2,
      result: removed(),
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
    await expect(remove(dir)).resolves.toMatchObject(removed());
    expect(gitCalls("fetch")).toHaveLength(1);

    await repo.git("worktree", "add", "-q", "-b", BRANCH, wt());
    await commitIn(wt(), "more");
    await expect(remove(wt())).resolves.toMatchObject(
      removed({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [NOT_MERGED],
      })
    );
    await expect(hasBranch()).resolves.toBeTruthy();
  });

  it.each([
    [
      "a merged pull request holds the tip",
      (tip: string) => ({ stdout: JSON.stringify([{ headRefOid: tip }]) }),
      {},
    ],
    [
      "no merged pull request holds it",
      () => ({ stdout: "[]" }),
      {
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [NOT_MERGED],
      },
    ],
    [
      "gh fails",
      () => ({ status: 1, stderr: "gh down\n" }),
      {
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [NOT_MERGED, "merged PR check failed: gh down"],
      },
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
      removed({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [
          NOT_MERGED,
          "fetch failed: fatal: offline",
          "merge check failed: gh down",
        ],
      })
    );
  });

  it.each([
    ["worktree", { branchDeleted: false, branchKept: "policy" }, true],
    ["worktree+branch", {}, false],
  ])(
    "applies the policy %s with no merge check",
    async (teardown, over, kept) => {
      repo.config({ teardown });
      const dir = await add();
      await commitIn(dir);
      await expect(remove(dir)).resolves.toStrictEqual(removed(over));
      await expect(hasBranch()).resolves.toBe(kept);
    }
  );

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
    writeFileSync(path.join(dir, "junk.txt"), "x");
    writeFileSync(path.join(dir, "secret.log"), "x");

    const refusal = failed(
      "dirty_worktree",
      `${dir} has work that removing it would lose`,
      {
        changes: ["?? junk.txt"],
        existing: dir,
        files: ["?? junk.txt", "!! secret.log"],
        hardToRebuild: ["secret.log"],
      }
    );

    await expect(remove(dir)).resolves.toMatchObject(refusal);
    await expect(remove(dir, "--dry-run")).resolves.toMatchObject(refusal);
    const worktrees = await listed();

    expect({
      trash: existsSync(trash()),
      worktrees: worktrees.length,
    }).toStrictEqual({ trash: false, worktrees: 2 });
    await expect(hasBranch()).resolves.toBeTruthy();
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

  it.each([
    ["git removes it", "--no-such-flag", 1],
    ["git fails", "--force", 1],
    ["git leaves the folder", "--force", 0],
  ])(
    "--force removes work to lose and leaves no folder and no record when %s",
    async (_name, failing, status) => {
      const dir = await add();
      writeFileSync(path.join(dir, "junk.txt"), "x");
      failGit((args) => args.includes(failing), "error: busy\n", status);
      await expect(remove(dir, "--force")).resolves.toStrictEqual(removed());
      expect({ gone: existsSync(dir), listed: await listed() }).toStrictEqual({
        gone: false,
        listed: [`worktree ${repo.root}`],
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

  it("gives the result of a dry run with no write and no network", async () => {
    const dir = await add();
    await commitIn(dir);
    const before = await listed();

    await expect(remove(dir, "--dry-run")).resolves.toStrictEqual(
      removed({ branchDeleted: false, dryRun: true })
    );
    expect(
      spawned().filter(([, ...args]) =>
        ["fetch", "move", "update-ref", "-D", "remove"].some((word) =>
          args.includes(word)
        )
      )
    ).toStrictEqual([]);
    expect({ background: background(), listed: await listed() }).toStrictEqual({
      background: [],
      listed: before,
    });
  });

  it("clears in the background what a stopped run left in the trash, also of a different repository, and follows no link there", async () => {
    const other = path.join(path.dirname(repo.root), "other");
    await repo.git("init", "-q", other);
    await repo.git("-C", other, "commit", "-q", "--allow-empty", "-m", "i");
    mkdirSync(trash(), { recursive: true });
    await repo.git(
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(trash(), "left")
    );
    await repo.git(
      "-C",
      other,
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(trash(), "theirs")
    );
    const live = path.join(root(), "repo", "live");
    await repo.git("worktree", "add", "-q", "--detach", live);
    symlinkSync(live, path.join(trash(), "link"));
    writeFileSync(path.join(trash(), "file"), "x");

    await remove(await add());
    await settle();

    const [others, worktrees] = await Promise.all([
      repo.git("-C", other, "worktree", "list"),
      listed(),
    ]);

    expect({
      live: existsSync(live),
      other: others.trim().split("\n").length,
      trash: readdirSync(trash()).toSorted(),
      worktrees: worktrees.length,
    }).toStrictEqual({
      live: true,
      other: 1,
      trash: ["file", "link"],
      worktrees: 2,
    });
  });

  it.each([
    [[], "bad_args", () => "remove needs one <path>"],
    [["a", "b"], "bad_args", () => "remove needs one <path>"],
    [
      ["--nope", "a"],
      "bad_args",
      () =>
        "Unknown option '--nope'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- \"--nope\"",
    ],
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
  const { add, removed } = useWorktrees(repo);

  it("removes it with git worktree remove and its --force retry, with no trash", async () => {
    const dir = await add();
    await repo.git("-C", dir, "submodule", "-q", "update", "--init");
    await expect(
      repo.cli("remove", dir, "--keep-tab").then((run) => run.json)
    ).resolves.toStrictEqual(
      removed({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [NOT_MERGED, expect.stringMatching(/^fetch failed: /u)],
      })
    );
    expect(gitCalls("move")).toStrictEqual([]);
  });

  it("refuses a changed file and a commit that only the submodule holds", async () => {
    const dir = await add();
    await repo.git("-C", dir, "submodule", "-q", "update", "--init");
    const sub = path.join(dir, "sub");
    writeFileSync(path.join(sub, "new.txt"), "new");
    await repo.git("-C", sub, "commit", "-q", "--allow-empty", "-m", "mine");

    const head = await repo.git("-C", sub, "rev-parse", "--short", "HEAD");
    const short = head.trim();

    const run = await repo.cli("remove", dir, "--keep-tab");
    const changes = [" M sub", "sub: ?? new.txt", `sub: unpushed ${short}`];

    expect(run.json).toStrictEqual(
      failed("dirty_worktree", `${dir} has work that removing it would lose`, {
        changes,
        existing: dir,
        files: changes,
        hardToRebuild: [],
      })
    );
  });
});
