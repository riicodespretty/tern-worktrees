import { existsSync } from "node:fs";
import path from "node:path";

import { failed, succeeded, writeOptions } from "@test/blackbox.test-utils.ts";
import {
  runCreate,
  setUpCreate,
  worktreePaths,
} from "@test/create.test-utils.ts";
import {
  ghFixture,
  ghLog,
  ghPrView,
  git,
  managedPath,
  prepareRepos,
  tempDir,
  useGithubOrigin,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

const URL = "https://github.com/virtusize/aoyama/issues/342";

const VIEW =
  "issue view 342 --repo virtusize/aoyama --json number,title,labels,issueType,state";

const BUG_BRANCH = "fix/342-fix-broken-picker";

let repo: RepoFixture;
let cloneRoot: string;

const view = (extra = {}) => {
  ghFixture(
    [
      "issue",
      "view",
      "342",
      "--repo",
      "virtusize/aoyama",
      "--json",
      "number,title,labels,issueType,state",
    ],
    JSON.stringify({
      issueType: null,
      labels: [{ name: "BUG" }],
      number: 342,
      state: "OPEN",
      title: "Fix the broken picker",
      ...extra,
    })
  );
};

const tagBranch = async (branch: string, issue: string) => {
  await git(repo.dir, "branch", branch);
  await git(repo.dir, "config", `branch.${branch}.ternIssue`, issue);
};

const suggest = async () =>
  await runCreate("--repo", repo.dir, "--issue", URL, "--suggest");

describe("tern-wt create --issue", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    const setup = await setUpCreate();
    ({ repo } = setup);
    cloneRoot = tempDir("clones");
    writeOptions(setup.sandbox, JSON.stringify({ cloneRoot }));
    await useGithubOrigin();
    view();
  });

  it.each([
    ["a fix label in any case", { labels: [{ name: "BUG" }] }, BUG_BRANCH],
    [
      "the issue type Bug",
      { issueType: { name: "Bug" }, labels: [] },
      BUG_BRANCH,
    ],
    [
      "no fix label and no Bug type",
      { labels: [{ name: "enhancement" }] },
      "feat/342-fix-broken-picker",
    ],
  ])("names the branch for %s", async (_name, fields, branch) => {
    view(fields);
    await expect(suggest()).resolves.toMatchObject(succeeded({ branch }));
  });

  it.each([
    [
      "drops a leading [tag], issue numbers, accents and stop words, and keeps five words",
      "[UI] Fix the Café picker (#12) for menus and sizes now #9",
      "fix/342-fix-cafe-picker-menus-sizes",
    ],
    [
      "keeps at most 40 characters of words",
      "Internationalization localization configuration",
      "fix/342-internationalization-localization",
    ],
    ["gives no words for a title of stop words", "the and !!!", "fix/342"],
  ])("%s in the branch name", async (_name, title, branch) => {
    view({ title });
    await expect(suggest()).resolves.toMatchObject(succeeded({ branch }));
  });

  it("records the issue URL in branch.<branch>.ternIssue and asks gh only for the issue view", async () => {
    await expect(
      runCreate("--repo", repo.dir, "--issue", URL, "--no-tab")
    ).resolves.toMatchObject(
      succeeded({
        branch: BUG_BRANCH,
        issue: { number: 342, title: "Fix the broken picker", url: URL },
        kind: "linked",
        path: managedPath("fix-342-fix-broken-picker"),
        status: "created",
        warnings: [],
      })
    );
    await expect(
      git(repo.dir, "config", "--get", `branch.${BUG_BRANCH}.ternIssue`)
    ).resolves.toBe(`${URL}\n`);
    expect(ghLog()).toStrictEqual([VIEW]);
  });

  it("reuses first a related branch whose ternIssue names the issue, then a related branch with no ternIssue", async () => {
    await git(repo.dir, "branch", "feat/342-colleague");
    await tagBranch("fix/342-mine", URL);
    await tagBranch(
      "fix/342-other",
      "https://github.com/virtusize/aoyama/issues/343"
    );
    await expect(suggest()).resolves.toMatchObject(
      succeeded({ branch: "fix/342-mine" })
    );
    await git(repo.dir, "branch", "--quiet", "-D", "fix/342-mine");
    await expect(suggest()).resolves.toMatchObject(
      succeeded({ branch: "feat/342-colleague" })
    );
  });

  it("adds -2 to a name that a branch of a different issue holds", async () => {
    await tagBranch(BUG_BRANCH, "https://github.com/elsewhere/repo/issues/342");
    await expect(suggest()).resolves.toMatchObject(
      succeeded({ branch: `${BUG_BRANCH}-2` })
    );
  });

  it("warns issue closed: for a closed issue", async () => {
    view({ state: "CLOSED" });
    await expect(
      runCreate("--repo", repo.dir, "--issue", URL, "--no-tab")
    ).resolves.toMatchObject(
      succeeded({ status: "created", warnings: [`issue closed: ${URL}`] })
    );
  });

  it("opens the pull request of a pull request URL", async () => {
    await repo.pushBranch("feature/pr");
    ghPrView("feature/pr");
    await expect(
      runCreate(
        "--repo",
        repo.dir,
        "--issue",
        "https://github.com/virtusize/aoyama/pull/7",
        "--no-tab"
      )
    ).resolves.toMatchObject(
      succeeded({
        branch: "feature/pr",
        path: managedPath("feature-pr"),
        status: "created",
        warnings: [],
      })
    );
  });

  it.each(["342", "#342"])(
    "reads the issue number %s in the repository of --repo",
    async (reference) => {
      await expect(
        runCreate("--repo", repo.dir, "--issue", reference, "--suggest")
      ).resolves.toMatchObject(
        succeeded({ branch: BUG_BRANCH, repo: repo.dir })
      );
    }
  );

  it("gives not_cloned with path and repo for an issue URL without --repo and without a clone, and clones nothing", async () => {
    const clone = path.join(cloneRoot, "virtusize", "aoyama");
    await expect(runCreate("--issue", URL, "--suggest")).resolves.toStrictEqual(
      failed("not_cloned", `virtusize/aoyama is not cloned at ${clone}`, {
        path: clone,
        repo: "virtusize/aoyama",
      })
    );
    expect(ghLog()).toStrictEqual([]);
    expect(existsSync(clone)).toBeFalsy();
  });

  it("names the branch with --branch", async () => {
    await expect(
      runCreate(
        "--repo",
        repo.dir,
        "--issue",
        "342",
        "--branch",
        "custom/name",
        "--no-tab"
      )
    ).resolves.toMatchObject(
      succeeded({ branch: "custom/name", status: "created" })
    );
    await expect(
      git(repo.dir, "config", "--get", "branch.custom/name.ternIssue")
    ).resolves.toBe(`${URL}\n`);
  });

  it("prints {branch, issue, repo, warnings} with --suggest and changes nothing", async () => {
    await expect(suggest()).resolves.toStrictEqual(
      succeeded({
        branch: BUG_BRANCH,
        issue: { number: 342, title: "Fix the broken picker", url: URL },
        repo: repo.dir,
        warnings: [],
      })
    );
    await expect(git(repo.dir, "branch", "--list", "fix/*")).resolves.toBe("");
    await expect(worktreePaths(repo.dir)).resolves.toStrictEqual([repo.dir]);
    await expect(git(repo.dir, "config", "--list")).resolves.not.toMatch(
      /ternissue/iu
    );
    expect(ghLog()).toStrictEqual([VIEW]);
  });
});
