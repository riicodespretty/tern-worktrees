import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  failed,
  initRepo,
  runCli,
  succeeded,
  useCloneRoot,
} from "@test/blackbox.test-utils.ts";
import { contract, ghFixture, ghLog } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

const LIST_ARGS = [
  "--limit",
  "200",
  "--json",
  "nameWithOwner,isPrivate,description",
];

const ME_REPOS = [
  { description: "Main app", isPrivate: true, nameWithOwner: "me/aoyama" },
  { description: "", isPrivate: false, nameWithOwner: "me/other" },
];

const ACME_REPOS = [
  { description: "Tool", isPrivate: false, nameWithOwner: "acme/tool" },
];

const NOT_LOCAL = ME_REPOS.map((repo) => ({ ...repo, local: null }));

const ghRepos = (owner: string, repos: typeof ME_REPOS) => {
  ghFixture(["repo", "list", owner, ...LIST_ARGS], JSON.stringify(repos));
};

const ghUser = () => {
  ghFixture(["api", "user", "--jq", ".login"], "me\n");
  ghRepos("me", ME_REPOS);
};

let cloneRoot: string;

describe("tern-wt repos", () => {
  beforeEach(() => {
    ({ cloneRoot } = useCloneRoot());
  });

  it("gives the user, then each organization, with one repo list for each owner in the gh log", async () => {
    ghUser();
    ghFixture(["org", "list"], "acme\n");
    ghRepos("acme", ACME_REPOS);
    await expect(runCli(["repos"])).resolves.toStrictEqual(
      succeeded({
        owners: ["me", "acme"],
        repos: [
          ...NOT_LOCAL,
          ...ACME_REPOS.map((repo) => ({ ...repo, local: null })),
        ],
        warnings: [],
      })
    );
    const [login, orgs, ...lists] = ghLog();
    expect([login, orgs, lists.toSorted()]).toStrictEqual([
      "api user --jq .login",
      "org list",
      [
        `repo list acme ${LIST_ARGS.join(" ")}`,
        `repo list me ${LIST_ARGS.join(" ")}`,
      ],
    ]);
  });

  it("gives the contract fixture for a user with no organization", async () => {
    ghUser();
    ghFixture(["org", "list"], "");
    await expect(runCli(["repos"])).resolves.toStrictEqual(
      succeeded(contract("repos", {}))
    );
  });

  it("gives the clone path as local for a clone at <cloneRoot>/<owner>/<name>, and null for a folder that is no clone", async () => {
    ghUser();
    ghFixture(["org", "list"], "");
    const clone = path.join(cloneRoot, "me", "aoyama");
    await initRepo(clone, "git@github.com:me/aoyama.git");
    mkdirSync(path.join(cloneRoot, "me", "other"));
    await expect(runCli(["repos"])).resolves.toMatchObject({
      json: {
        repos: [
          { local: clone, nameWithOwner: "me/aoyama" },
          { local: null, nameWithOwner: "me/other" },
        ],
      },
      status: 0,
    });
  });

  it("drops an organization whose repo list fails, with a warning", async () => {
    ghUser();
    ghFixture(["org", "list"], "acme\n");
    await expect(runCli(["repos"])).resolves.toStrictEqual(
      succeeded({
        owners: ["me"],
        repos: NOT_LOCAL,
        warnings: ["repo list acme failed: fake gh: no fixture"],
      })
    );
  });

  it("gives only the user with a warning when org list fails", async () => {
    ghUser();
    await expect(runCli(["repos"])).resolves.toStrictEqual(
      succeeded({
        owners: ["me"],
        repos: NOT_LOCAL,
        warnings: ["org list failed: fake gh: no fixture"],
      })
    );
  });

  it("fails with gh_failed when gh cannot read the login", async () => {
    await expect(runCli(["repos"])).resolves.toStrictEqual(
      failed("gh_failed", "fake gh: no fixture")
    );
    expect(ghLog()).toStrictEqual(["api user --jq .login"]);
  });

  it("fails with bad_args for a positional and runs no gh", async () => {
    await expect(runCli(["repos", "me"])).resolves.toStrictEqual(
      failed(
        "bad_args",
        "Unexpected argument 'me'. This command does not take positional arguments"
      )
    );
    expect(ghLog()).toStrictEqual([]);
  });
});
