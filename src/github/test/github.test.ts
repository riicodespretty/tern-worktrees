import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import {
  clonePath,
  cloneDestination,
  cloneRepo,
  defaultBranch,
  listPullRequests,
  parseNameWithOwner,
  readOrigin,
} from "@/github/github.ts";
import { issueBranchName } from "@/github/issue.ts";

const FIX = ["bug", "fix", "regression", "hotfix"];
const ME_APP = { name: "app", owner: "me" };

type NameRow = [string, string | null, string[], string[], string];

const NAME_ROWS: NameRow[] = [
  ["Crash", "Bug", [], FIX, "fix/12-crash"],
  ...FIX.map(
    (label) =>
      [
        "Crash",
        "Feature",
        [label.toUpperCase()],
        FIX,
        "fix/12-crash",
      ] satisfies NameRow
  ),
  ["Crash", null, ["Urgent"], ["URGENT"], "fix/12-crash"],
  ["Crash", null, ["bug"], ["urgent"], "feat/12-crash"],
  ["Debug startup", "Feature", ["debug"], ["bug"], "feat/12-debug-startup"],
  ["[UI] The café of the états (#342)", null, [], FIX, "feat/12-cafe-etats"],
  ["la journée des données", null, [], FIX, "feat/12-la-journee-des-donnees"],
  ["alpha [UI] beta", null, [], FIX, "feat/12-alpha-ui-beta"],
  [" \t[UI] alpha", null, [], FIX, "feat/12-alpha"],
  ["[UI]alpha", null, [], FIX, "feat/12-alpha"],
  ["alpha(#12)beta", null, [], FIX, "feat/12-alphabeta"],
  ["Fix the constructor crash", null, [], FIX, "feat/12-fix-constructor-crash"],
  [`« L'IA » “can't” "stop" #12`, null, [], FIX, "feat/12-lia-cant-stop"],
  [
    "a an and for in of on the to dashboard",
    null,
    [],
    FIX,
    "feat/12-dashboard",
  ],
  [
    "one two three four five six seven",
    null,
    [],
    FIX,
    "feat/12-one-two-three-four-five",
  ],
  [
    "abcdefghij klmnopqrst uvwxyzabcd efghijk z",
    null,
    [],
    FIX,
    "feat/12-abcdefghij-klmnopqrst-uvwxyzabcd-efghijk",
  ],
  [
    "abcdefghij klmnopqrst uvwxyzabcd efghijkl z",
    null,
    [],
    FIX,
    "feat/12-abcdefghij-klmnopqrst-uvwxyzabcd",
  ],
  [
    "... crash@{startup} / then..retry.lock ---",
    null,
    [],
    FIX,
    "feat/12-crash-startup-then-retry-lock",
  ],
  ["Journée cafe\u0301 v2 #34", null, [], [], "feat/12-journee-cafe-v2"],
  ...[
    "",
    "[UI] (#12) #34",
    "a the of",
    "!!!",
    "abcdefghijklmnopqrstuvwxyzabcdefghijklmno",
  ].map((title) => [title, null, [], FIX, "feat/12"] satisfies NameRow),
];

describe(issueBranchName, () => {
  it.each(NAME_ROWS)(
    "names %j with type %s and labels %j",
    (title, type, labels, fixLabels, expected) => {
      const issueType = type === null ? null : { name: type };
      const named = labels.map((name) => ({ name }));
      expect(issueBranchName(12, title, issueType, named, fixLabels)).toBe(
        expected
      );
    }
  );
});

describe(parseNameWithOwner, () => {
  it.each([[[]], [["me/a", "me/b"]], [["nope"]]])(
    "throws bad_args for %j",
    (positionals) => {
      expect(() => parseNameWithOwner("clone", positionals)).toThrow(
        new CliError("bad_args", "clone needs one <owner/name>")
      );
    }
  );

  it("reads one owner and name", () => {
    expect(parseNameWithOwner("clone", ["me/app"])).toStrictEqual(ME_APP);
  });
});

describe("GitHub reads", () => {
  const repo = useRepo("origin");

  it.each([
    [
      "https://github.com/Me/App.git",
      { github: { name: "App", owner: "Me" }, present: true },
    ],
    ["../elsewhere.git", { github: null, present: true }],
  ])("reads the origin %s", async (url, origin) => {
    await repo.git("remote", "set-url", "origin", url);
    await expect(readOrigin(repo.root)).resolves.toStrictEqual({
      ...origin,
      url,
    });
  });

  it("reads no origin without the remote", async () => {
    await repo.git("remote", "remove", "origin");
    await expect(readOrigin(repo.root)).resolves.toStrictEqual({
      github: null,
      present: false,
      url: "",
    });
  });

  it("gives origin/HEAD, else the GitHub answer, else the current branch", async () => {
    const gh = fakeTool("gh", () => ({ stdout: "trunk\n" }));
    await expect(defaultBranch(repo.root, ME_APP)).resolves.toBe("main");
    await repo.git("remote", "set-head", "origin", "-d");
    await repo.git("switch", "-q", "-c", "here");
    await expect(defaultBranch(repo.root, ME_APP)).resolves.toBe("trunk");
    await expect(defaultBranch(repo.root, null)).resolves.toBe("here");
    expect(gh.calls).toStrictEqual([
      [
        "repo",
        "view",
        "me/app",
        "--json",
        "defaultBranchRef",
        "--jq",
        ".defaultBranchRef.name",
      ],
    ]);
  });

  it("fails with gh_failed and git_failed when neither answers", async () => {
    fakeTool("gh", () => ({ status: 1, stderr: "offline\n" }));
    await repo.git("remote", "set-head", "origin", "-d");
    await expect(defaultBranch(repo.root, ME_APP)).rejects.toStrictEqual(
      new CliError("gh_failed", "offline")
    );
    await expect(
      defaultBranch(path.dirname(repo.root), null)
    ).rejects.toMatchObject({ code: "git_failed" });
  });

  it("lists the pull requests that the filters select, or gives the gh error", async () => {
    const gh = fakeTool("gh", (args) =>
      args.includes("open")
        ? { stdout: '[{"number":7}]' }
        : { status: 1, stderr: " down \n" }
    );

    await expect(
      listPullRequests(ME_APP, ["--state", "open"], ["number"])
    ).resolves.toStrictEqual({
      error: null,
      prs: [{ number: 7 }],
    });
    await expect(
      listPullRequests(ME_APP, [], ["number", "title"])
    ).resolves.toStrictEqual({ error: "down", prs: [] });
    expect(gh.calls).toStrictEqual([
      ["pr", "list", "--repo", "me/app", "--state", "open", "--json", "number"],
      ["pr", "list", "--repo", "me/app", "--json", "number,title"],
    ]);
  });
});

describe("clone paths", () => {
  const repo = useRepo("plain");
  const cloneRoot = () => path.join(repo.home, "Developer");
  const at = (...parts: string[]) => path.join(cloneRoot(), ...parts);

  const state = async (owner: string, name: string) => {
    const found = await clonePath({ name, owner }, cloneRoot());

    return found.state;
  };

  const makeClone = async (dir: string, url: string | null) => {
    await repo.git("clone", "-q", repo.root, dir);

    await (url === null
      ? repo.git("-C", dir, "remote", "remove", "origin")
      : repo.git("-C", dir, "remote", "set-url", "origin", url));
  };

  it("tells a clone of the repository from anything else at the path", async () => {
    await makeClone(at("me", "app"), "git@github.com:ME/App.git");
    await makeClone(at("me", "other"), "https://github.com/me/nope.git");
    await makeClone(at("me", "bare"), null);
    await makeClone(at("you"), "https://github.com/you/inner");
    mkdirSync(at("you", "inner"));
    mkdirSync(at("me", "plain"));

    await expect(
      Promise.all([
        state("me", "app"),
        state("me", "other"),
        state("me", "bare"),
        state("you", "inner"),
        state("me", "plain"),
        state("me", "gone"),
      ])
    ).resolves.toStrictEqual([
      "clone",
      "conflict",
      "conflict",
      "conflict",
      "conflict",
      null,
    ]);
  });

  it("uses the clone root of the options file and throws path_conflict on a taken path", async () => {
    repo.config({ cloneRoot: path.join(repo.home, "src") });
    mkdirSync(path.join(repo.home, "src", "me", "app"), { recursive: true });
    const root = path.join(repo.home, "src", "me", "app");
    await expect(cloneDestination(ME_APP)).rejects.toStrictEqual(
      new CliError(
        "path_conflict",
        `${root} exists and is not a clone of me/app`,
        { path: root }
      )
    );
    await expect(
      cloneDestination({ name: "x", owner: "me" })
    ).resolves.toStrictEqual({
      root: path.join(repo.home, "src", "me", "x"),
      state: null,
    });
  });

  it("reuses a clone, or clones into a new owner folder with gh", async () => {
    const gh = fakeTool("gh", (args) => {
      mkdirSync(args[3]);

      return {};
    });

    await expect(cloneRepo(ME_APP)).resolves.toStrictEqual({
      cloned: true,
      root: at("me", "app"),
    });
    expect(gh.calls).toStrictEqual([
      ["repo", "clone", "me/app", at("me", "app")],
    ]);
    await makeClone(at("me", "lib"), "https://github.com/me/lib");
    await expect(
      cloneRepo({ name: "lib", owner: "me" })
    ).resolves.toStrictEqual({ cloned: false, root: at("me", "lib") });
    expect(gh.calls).toHaveLength(1);
  });

  it("makes a missing tern-wt folder with mode 700 for a clone root in it", async () => {
    const home = path.join(repo.home, "tern-wt");
    rmSync(home, { force: true, recursive: true });
    repo.config({ cloneRoot: path.join(home, "clones") });
    fakeTool("gh", () => ({}));
    await cloneRepo(ME_APP);
    expect(statSync(home).mode.toString(8).slice(-3)).toBe("700");
  });

  it("fails with gh_failed when the clone fails", async () => {
    fakeTool("gh", () => ({ status: 1, stderr: "denied" }));
    await expect(cloneRepo(ME_APP)).rejects.toStrictEqual(
      new CliError("gh_failed", "denied")
    );
    expect(existsSync(at("me"))).toBeTruthy();
  });
});
