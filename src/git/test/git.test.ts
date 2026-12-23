import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, spawned } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import {
  heldCommits,
  remoteTips,
  stashCommits,
  commitsOffRemotes,
  unpushedCommits,
} from "@/git/commits/history.ts";
import {
  commitIfAny,
  commitOf,
  currentBranch,
  fetchesRef,
  fetchOrigin,
  hasRef,
  isAncestor,
  originFetches,
  requireBranchName,
} from "@/git/git.ts";
import {
  checkoutAt,
  linkedMainOf,
  linkedOf,
  mainCheckoutOf,
  parseLayout,
  readLayout,
  repoRoot,
  requireCheckoutAt,
  requireRepoRoot,
} from "@/git/layout/layout.ts";

const REF = "refs/remotes/origin/feature/x";
const PATTERN = "+refs/heads/*/head:refs/remotes/origin/*/head";
const XX = "+refs/heads/x*x:refs/remotes/origin/x*x";

const gitCalls = () => spawned().filter(([program]) => program === "git");

const write = (file: string, text = "") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const layoutOf = (fields: string[]) => parseLayout(fields.join("\n"));

describe(fetchesRef, () => {
  it.each([
    [["+refs/heads/*:refs/remotes/origin/*"], REF, true],
    [[`+refs/heads/feature/x:${REF}`], REF, true],
    [["+refs/heads/main:refs/remotes/origin/main", `x:${REF}`], REF, true],
    [[PATTERN], "refs/remotes/origin/feature/head", true],
    [
      ["+refs/heads/main:refs/remotes/origin/main"],
      "refs/remotes/origin/mainline",
      false,
    ],
    [["+refs/heads/x:refs/remotes/origin/x"], REF, false],
    [["+refs/heads/*:refs/remotes/upstream/*"], REF, false],
    [[PATTERN], REF, false],
    [[PATTERN], "refs/remotes/upstream/feature/head", false],
    [[`${REF}:refs/heads/feature/x`], REF, false],
    [[XX], "refs/remotes/origin/xx", true],
    [[XX], "refs/remotes/origin/x", false],
    [["refs/remotes/origin/*"], REF, false],
    [
      ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/feature/x"],
      REF,
      false,
    ],
    [[], REF, false],
  ])("gives for %j and %s: %s", (specs, ref, expected) => {
    expect(fetchesRef(specs, ref)).toBe(expected);
  });
});

describe(mainCheckoutOf, () => {
  it.each([
    ["no repository", [], null],
    [
      "a bare repository",
      ["/b.git", "/b.git", "true", "/b.git/FETCH_HEAD"],
      null,
    ],
    ["a main checkout", ["/r/.git", "/r/.git", "false", "/f", "/r"], "/r"],
    ["a git folder", ["/r/.git", "/r/.git", "false", "/f"], "/r"],
    [
      "a linked worktree",
      ["/r/.git", "/r/.git/worktrees/l", "false", "/f", "/l"],
      "/r",
    ],
    [
      "a linked worktree of a git folder not named .git",
      ["/m", "/m/worktrees/l", "false", "/f", "/l"],
      null,
    ],
    ["a git folder elsewhere", ["/m", "/m", "false", "/f", "/r"], "/r"],
    [
      "a submodule",
      ["/r/.git/modules/s", "/r/.git/modules/s", "false", "/f", "/r/s", "/r"],
      null,
    ],
    [
      "a submodule with its own .git folder",
      ["/r/s/.git", "/r/s/.git", "false", "/f", "/r/s", "/r"],
      "/r/s",
    ],
  ])("gives for %s: %s", (_name, fields, expected) => {
    expect(mainCheckoutOf(layoutOf(fields))).toBe(expected);
  });

  it("reads each field of the rev-parse lines", () => {
    expect(layoutOf(["/c", "/g", "true", "/f", "/t", "/s"])).toStrictEqual({
      bare: true,
      commonDir: "/c",
      fetchHead: "/f",
      gitDir: "/g",
      superproject: "/s",
      topLevel: "/t",
    });
  });
});

describe("the layout of a folder", () => {
  const repo = useRepo("plain");

  it("gives the main checkout, the role and the linked main of each kind of folder", async () => {
    const base = path.dirname(repo.root);
    const at = (name: string) => path.join(base, name);
    await repo.git("worktree", "add", "-q", "-b", "side", at("linked"));
    await repo.git(
      "worktree",
      "add",
      "-q",
      "--relative-paths",
      "-b",
      "rel",
      at("rel")
    );
    await repo.git("init", "-q", "--separate-git-dir", at("meta"), at("sep"));
    await repo.git("-C", at("sep"), "commit", "-q", "--allow-empty", "-m", "i");
    await repo.git("-C", at("sep"), "worktree", "add", "-q", at("sep-linked"));
    await repo.git("init", "-q", "--bare", at("bare.git"));
    mkdirSync(at("sep/sub"));
    const main = { main: repo.root, role: "main" };
    const sep = at("sep");

    const rows: [string, string | null, object | null, string | null][] = [
      [repo.root, repo.root, main, null],
      [
        path.join(repo.root, "src"),
        repo.root,
        { main: repo.root, role: "inside" },
        null,
      ],
      [
        path.join(repo.root, ".git"),
        repo.root,
        { main: repo.root, role: "inside" },
        null,
      ],
      [at("linked"), repo.root, { main: repo.root, role: "linked" }, repo.root],
      [at("rel"), repo.root, { main: repo.root, role: "linked" }, repo.root],
      [sep, sep, { main: sep, role: "main" }, null],
      [at("sep/sub"), sep, { main: sep, role: "inside" }, null],
      [at("sep-linked"), null, null, null],
      [at("meta"), null, null, null],
      [at("bare.git"), null, null, null],
      [base, null, null, null],
    ];

    const found = await Promise.all(
      rows.map(async ([dir]) => [
        dir,
        await repoRoot(dir),
        await checkoutAt(dir),
        linkedMainOf(dir),
      ])
    );

    expect(found).toStrictEqual(rows);
    expect([linkedOf(sep), linkedOf(at("sep-linked"))]).toStrictEqual([
      null,
      null,
    ]);
    await expect(requireRepoRoot(at("linked"))).resolves.toBe(repo.root);
    await expect(requireCheckoutAt(repo.root)).resolves.toStrictEqual(main);
  });

  it("throws not_a_repo outside a repository", async () => {
    const dir = path.dirname(repo.root);

    const error = new CliError(
      "not_a_repo",
      `${dir} is not in a git repository`
    );

    await expect(requireRepoRoot(dir)).rejects.toStrictEqual(error);
    await expect(requireCheckoutAt(dir)).rejects.toStrictEqual(error);
  });

  it("reads the whole layout with one git process", async () => {
    const layout = await readLayout(repo.root);

    expect([layout.fetchHead, layout.superproject ?? null]).toStrictEqual([
      path.join(repo.root, ".git", "FETCH_HEAD"),
      null,
    ]);
    expect(gitCalls()).toHaveLength(1);
  });
});

describe("ref and commit reads", () => {
  const repo = useRepo("origin");

  const rev = async (...args: string[]) => {
    const out = await repo.git("rev-parse", ...args);

    return out.trim();
  };

  it("reads refs, commits, branches and ancestors", async () => {
    const head = await rev("HEAD");
    await repo.git("commit", "-q", "--allow-empty", "-m", "two");
    const tip = await rev("HEAD");
    const { root } = repo;

    await expect(
      Promise.all([
        hasRef(root, "refs/heads/main"),
        hasRef(root, "refs/heads/nope"),
        isAncestor(root, head, tip),
        isAncestor(root, tip, head),
        commitOf(root, "main"),
        commitIfAny(root, "origin/main"),
        commitIfAny(root, "nope"),
        currentBranch(root),
        requireBranchName(root, "ok/name"),
      ])
    ).resolves.toStrictEqual([
      true,
      false,
      true,
      false,
      tip,
      head,
      null,
      "main",
      undefined,
    ]);
    await expect(commitOf(root, "nope")).rejects.toMatchObject({
      code: "git_failed",
    });
    await expect(requireBranchName(root, "bad..name")).rejects.toStrictEqual(
      new CliError("bad_args", "bad branch name bad..name")
    );

    await repo.git("tag", "main");
    await repo.git("switch", "-q", "--detach");

    await expect(currentBranch(root)).resolves.toBeNull();
  });

  it("fetches origin with or without prune and warns when the fetch fails", async () => {
    await expect(
      Promise.all([fetchOrigin(repo.root, true), fetchOrigin(repo.root, false)])
    ).resolves.toStrictEqual([null, null]);
    expect(
      gitCalls()
        .map((call) => call.slice(3).join(" "))
        .toSorted()
    ).toStrictEqual(["fetch --prune origin", "fetch origin"]);

    failGit((args) => args.includes("fetch"), " no network \n");

    await expect(fetchOrigin(repo.root, true)).resolves.toBe(
      "fetch failed: no network"
    );
  });

  it("tells if a fetch of origin writes a ref by the refspecs of the repository", async () => {
    const ref = "refs/remotes/origin/x";

    await expect(originFetches(repo.root, ref)).resolves.toBeTruthy();

    await repo.git("config", "--add", "remote.origin.fetch", "^refs/heads/x");

    await expect(originFetches(repo.root, ref)).resolves.toBeFalsy();
  });

  it("finds the commits that no remote branch holds", async () => {
    const pushed = await rev("HEAD");
    await repo.git("commit", "-q", "--allow-empty", "-m", "local");
    const local = await rev("HEAD");
    const short = await rev("--short", "HEAD");
    write(path.join(repo.root, "README.md"), "stash me\n");
    await repo.git("stash", "-q");
    const stash = await rev("stash@{0}");

    await expect(
      Promise.all([
        remoteTips(repo.root),
        unpushedCommits(repo.root, []),
        unpushedCommits(repo.root, [local, "f".repeat(40)]),
        commitsOffRemotes(repo.root, [pushed]),
        stashCommits(repo.root),
      ])
    ).resolves.toStrictEqual([
      [pushed, pushed],
      [short],
      [],
      [{ hash: local, short }],
      [{ hash: stash, short: stash.slice(0, short.length) }],
    ]);

    const out = await repo.git(
      "commit-tree",
      "-m",
      "loose",
      "-p",
      pushed,
      "HEAD^{tree}"
    );

    const loose = out.trim();
    const off = await commitsOffRemotes(repo.root, [loose]);

    expect(off.map(({ hash }) => hash).toSorted()).toStrictEqual(
      [local, loose].toSorted()
    );
  });

  it("holds each commit in the object store unless only ovnfs remote refs hold it", async () => {
    const head = await rev("HEAD");
    await repo.git("commit", "-q", "--allow-empty", "-m", "ovnfs");
    const leaving = await rev("HEAD");
    await repo.git("update-ref", "refs/remotes/ovnfs/c/main", leaving);
    await repo.git("reset", "-q", "--hard", head);
    const tree = await rev("HEAD^{tree}");

    await expect(
      heldCommits(repo.root, [head, leaving, tree, "f".repeat(40)])
    ).resolves.toStrictEqual(new Set([head]));

    spawned().length = 0;

    await expect(heldCommits(repo.root, [])).resolves.toStrictEqual(new Set());
    expect(spawned()).toStrictEqual([]);
  });
});
