import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { loadConfig } from "@/config/config.ts";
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
import { issueBranchName, issueStart } from "@/github/issue.ts";
import type { IssueOptions } from "@/github/issue.ts";

const start = async (options: Partial<IssueOptions>) =>
  await issueStart(
    { new: false, suggest: false, ...options },
    loadConfig(),
    async () => await Promise.resolve([])
  );

const FIX = ["bug", "fix", "regression", "hotfix"];
const ME_APP = { name: "app", owner: "me" };

const PREFIX_ROWS: [string | null, string[], string[], string][] = [
  ["Bug", [], FIX, "fix"],
  ["Feature", ["BUG"], FIX, "fix"],
  ["Feature", ["FIX"], FIX, "fix"],
  ["Feature", ["REGRESSION"], FIX, "fix"],
  ["Feature", ["HOTFIX"], FIX, "fix"],
  [null, ["Urgent"], ["URGENT"], "fix"],
  [null, ["bug"], ["urgent"], "feat"],
  ["Feature", ["debug"], ["bug"], "feat"],
];

const TITLE_ROWS = [
  ["Debug startup", "-debug-startup"],
  ["[UI] The café of the états (#342)", "-cafe-etats"],
  ["la journée des données", "-la-journee-des-donnees"],
  ["alpha [UI] beta", "-alpha-ui-beta"],
  [" \t[UI] alpha", "-alpha"],
  ["[UI]alpha", "-alpha"],
  ["alpha(#12)beta", "-alphabeta"],
  ["Fix the constructor crash", "-fix-constructor-crash"],
  [`« L'IA » “can't” "stop" #12`, "-lia-cant-stop"],
  ["a an and for in of on the to dashboard", "-dashboard"],
  ["one two three four five six seven", "-one-two-three-four-five"],
  [
    "abcdefghij klmnopqrst uvwxyzabcd efghijk z",
    "-abcdefghij-klmnopqrst-uvwxyzabcd-efghijk",
  ],
  [
    "abcdefghij klmnopqrst uvwxyzabcd efghijkl z",
    "-abcdefghij-klmnopqrst-uvwxyzabcd",
  ],
  [
    "... crash@{startup} / then..retry.lock ---",
    "-crash-startup-then-retry-lock",
  ],
  ["Journée cafe\u0301 v2 #34", "-journee-cafe-v2"],
  ["", ""],
  ["[UI] (#12) #34", ""],
  ["a the of", ""],
  ["!!!", ""],
  ["abcdefghijklmnopqrstuvwxyzabcdefghijklmno", ""],
];

describe(issueBranchName, () => {
  it.each(PREFIX_ROWS)(
    "gives the type %s and the labels %j with the fix labels %j the prefix %s",
    (type, labels, fixLabels, prefix) => {
      const issueType = type === null ? null : { name: type };
      const named = labels.map((name) => ({ name }));

      expect(issueBranchName(12, "Crash", issueType, named, fixLabels)).toBe(
        `${prefix}/12-crash`
      );
    }
  );

  it.each(TITLE_ROWS)("names the title %j with %j", (title, slug) => {
    expect(issueBranchName(12, title, null, [], FIX)).toBe(`feat/12${slug}`);
  });
});

describe(issueStart, () => {
  const repo = useRepo("plain");
  const ISSUE = "https://github.com/me/app/issues/12";

  const useIssue = async (state: string) => {
    await repo.git("remote", "add", "origin", "https://github.com/me/app");
    const view = { issueType: null, labels: [], number: 12, title: "Crash" };
    fakeTool("gh", () => ({ stdout: JSON.stringify({ ...view, state }) }));
  };

  it.each([
    [{ suggest: true }, "--suggest needs --issue"],
    [{ issue: "12", pr: "1" }, "--issue does not combine with --pr or --new"],
    [{ issue: "12", new: true }, "--issue does not combine with --pr or --new"],
  ])("refuses %j", async (options, message) => {
    await expect(start(options)).rejects.toStrictEqual(
      new CliError("bad_args", message)
    );
  });

  it("gives the pull request of a pull request URL with no warning", async () => {
    await useIssue("OPEN");

    await expect(
      start({ issue: "https://github.com/me/app/pull/7", repo: repo.root })
    ).resolves.toStrictEqual({
      checked: { repo: repo.root, source: { pr: "7" } },
      warnings: [],
    });
  });

  it("reuses no branch whose ternIssue names no repository or a different one, and warns only for a closed issue", async () => {
    await useIssue("OPEN");

    const other = "https://github.com/other/app/issues/12";
    await repo.git("branch", "feat/12-old");
    await repo.git("config", "branch.feat/12-old.ternIssue", "#12");
    await repo.git("branch", "fix/12");
    await repo.git("config", "branch.fix/12.ternIssue", other);

    await expect(
      start({ issue: "12", repo: repo.root, suggest: true })
    ).resolves.toStrictEqual({
      suggestion: {
        branch: "feat/12-crash",
        issue: { number: 12, title: "Crash", url: ISSUE },
        repo: repo.root,
        warnings: [],
      },
    });
  });

  it("fails with git_failed when git cannot read a ternIssue", async () => {
    await useIssue("CLOSED");
    await repo.git("branch", "fix/12");
    failGit((args) => args.includes("--get"), " broken \n", 3);

    await expect(
      start({ issue: "12", repo: repo.root, suggest: true })
    ).rejects.toStrictEqual(new CliError("git_failed", "broken"));
  });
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

    const jq = "--jq .defaultBranchRef.name";

    expect(gh.calls).toStrictEqual([
      `repo view me/app --json defaultBranchRef ${jq}`.split(" "),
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
    await repo.git("init", "-q", dir);

    if (url !== null) {
      await repo.git("-C", dir, "remote", "add", "origin", url);
    }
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
