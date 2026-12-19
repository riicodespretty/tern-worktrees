import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import type { Sandbox } from "@test/sandbox.test-utils.ts";
import {
  contract,
  ghFixture,
  logGitCalls,
  readLog,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run as clone } from "@/commands/clone/clone.ts";
import {
  initRepo,
  setUpCloneRoot,
  useLinkedCloneRoot,
} from "@/commands/clone/test/clone.test-utils.ts";
import { run as repos } from "@/commands/repos/repos.ts";

const LIST_ARGS = [
  "--limit",
  "200",
  "--json",
  "nameWithOwner,isPrivate,description",
];

const AOYAMA_ORIGIN = "git@github.com:me/aoyama.git";

let sandbox: Sandbox;
let cloneRoot: string;

describe("GitHub repo commands", () => {
  beforeEach(() => {
    ({ cloneRoot, sandbox } = setUpCloneRoot());
  });

  describe(repos, () => {
    const meRepos = [
      { description: "Main app", isPrivate: true, nameWithOwner: "me/aoyama" },
      { description: "", isPrivate: false, nameWithOwner: "me/other" },
    ];

    const acmeRepos = [
      { description: "Tool", isPrivate: false, nameWithOwner: "acme/tool" },
    ];

    beforeEach(() => {
      ghFixture(["api", "user", "--jq", ".login"], "me\n");
      ghFixture(["org", "list"], "acme\n\n");
      ghFixture(["repo", "list", "me", ...LIST_ARGS], JSON.stringify(meRepos));
    });

    it("lists the repos of the user and each org, and marks local clones", async () => {
      ghFixture(
        ["repo", "list", "acme", ...LIST_ARGS],
        JSON.stringify(acmeRepos)
      );
      await initRepo(path.join(cloneRoot, "me", "aoyama"), AOYAMA_ORIGIN);
      await initRepo(path.join(cloneRoot, "acme"));
      mkdirSync(path.join(cloneRoot, "acme", "tool"));
      await expect(repos([])).resolves.toStrictEqual({
        owners: ["me", "acme"],
        repos: [
          {
            description: "Main app",
            isPrivate: true,
            local: path.join(cloneRoot, "me", "aoyama"),
            nameWithOwner: "me/aoyama",
          },
          {
            description: "",
            isPrivate: false,
            local: null,
            nameWithOwner: "me/other",
          },
          {
            description: "Tool",
            isPrivate: false,
            local: null,
            nameWithOwner: "acme/tool",
          },
        ],
        warnings: [],
      });
    });

    it("marks a local clone when the clone root is a symbolic link", async () => {
      const linked = useLinkedCloneRoot();
      await initRepo(path.join(cloneRoot, "me", "aoyama"), AOYAMA_ORIGIN);
      const result = await repos([]);
      expect(result.repos.map((repo) => repo.local)).toStrictEqual([
        path.join(linked, "me", "aoyama"),
        null,
      ]);
    });

    it("drops an org whose repo list fails", async () => {
      await expect(repos([])).resolves.toStrictEqual({
        owners: ["me"],
        repos: meRepos.map((repo) => ({ ...repo, local: null })),
        warnings: ["repo list acme failed: fake gh: no fixture"],
      });
    });

    it("lists only the user when the user has no orgs", async () => {
      ghFixture(["org", "list"], "");
      await expect(cliJson(["repos"])).resolves.toStrictEqual(
        contract("repos", {})
      );
    });

    it("warns when gh cannot list the orgs", async () => {
      rmSync(path.join(sandbox.ghDir, "org_list.json"));
      await expect(repos([])).resolves.toStrictEqual({
        owners: ["me"],
        repos: meRepos.map((repo) => ({ ...repo, local: null })),
        warnings: ["org list failed: fake gh: no fixture"],
      });
    });

    it("raises gh_failed when gh cannot read the user login", async () => {
      rmSync(path.join(sandbox.ghDir, "api_user_--jq_.login.json"));
      await expect(repos([])).rejects.toMatchObject({
        code: "gh_failed",
        message: "fake gh: no fixture",
      });
    });

    it.each([
      ["another repository", "git@github.com:me/other.git"],
      ["no origin", undefined],
    ])(
      "gives no local clone for a checkout with %s, where clone raises path_conflict",
      async (_label, origin) => {
        const dest = path.join(cloneRoot, "me", "aoyama");
        await initRepo(dest, origin);
        const result = await repos([]);
        expect(result.repos.map((repo) => repo.local)).toStrictEqual([
          null,
          null,
        ]);
        await expect(clone(["me/aoyama"])).rejects.toMatchObject({
          code: "path_conflict",
          extra: { path: dest },
        });
      }
    );

    it("gives no local clone and runs no git for a listed name that is not a valid owner and name", async () => {
      ghFixture(
        ["repo", "list", "me", ...LIST_ARGS],
        JSON.stringify([
          { description: "", isPrivate: false, nameWithOwner: "me/.." },
        ])
      );
      const log = await logGitCalls();
      const result = await repos([]);
      expect(result.repos.map((repo) => repo.local)).toStrictEqual([null]);
      expect(readLog(log)).toHaveLength(0);
    });

    it("runs git only for dirs present under the clone root", async () => {
      await initRepo(path.join(cloneRoot, "me", "aoyama"), AOYAMA_ORIGIN);
      const log = await logGitCalls();
      await repos([]);
      expect(readLog(log)).toHaveLength(2);
    });

    it("rejects positional arguments", async () => {
      await expect(repos(["extra"])).rejects.toMatchObject({
        code: "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL",
      });
    });
  });
});
