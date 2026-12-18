import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import { gitSucceeds } from "@/git/git.ts";

import {
  addFakeCheckout,
  ghFixture,
  ghLog,
  ghPrView,
  git,
  gitShim,
  managedPath,
  ovnfsLog,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  useOvnfs,
  useSandbox,
} from "./helpers.ts";
import type { RepoFixture } from "./helpers.ts";

let repo: RepoFixture;
let cloneRoot = "";
const url = "https://github.com/virtusize/aoyama/issues/342";

const VIEW =
  "issue view 342 --repo virtusize/aoyama --json number,title,labels,issueType,state";

const view = (extra = {}): void => {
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

const checkoutOn = async (name: string, branch: string): Promise<string> => {
  const checkout = await addFakeCheckout(repo.dir, name);
  await git(checkout, "switch", "--quiet", "-c", branch);

  return checkout;
};

describe("create --issue", () => {
  beforeEach(async () => {
    const { pluginData } = useSandbox();
    cloneRoot = tempDir("clones");
    writeFileSync(
      path.join(pluginData, "config.json"),
      JSON.stringify({ cloneRoot })
    );
    repo = await tmpRepo("aoyama");
    await useGithubOrigin();
    view();
  });

  describe("from an issue", () => {
    it("suggests a branch and makes no branch, no worktree and no ternIssue setting", async () => {
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toStrictEqual({
        branch: "fix/342-fix-broken-picker",
        issue: { number: 342, title: "Fix the broken picker", url },
        repo: repo.dir,
        warnings: [],
      });
      await expect(
        git(repo.dir, "branch", "--list", "fix/342-*")
      ).resolves.toBe("");
      await expect(
        git(repo.dir, "worktree", "list", "--porcelain")
      ).resolves.not.toContain("fix-342");
      await expect(
        gitSucceeds(
          repo.dir,
          "config",
          "--get-regexp",
          String.raw`\.ternIssue$`
        )
      ).resolves.toBeFalsy();
      expect(ghLog()).toStrictEqual([VIEW]);
    });

    it("makes the worktree of the issue branch and records ternIssue, with no write on GitHub", async () => {
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        issue: { number: 342, title: "Fix the broken picker", url },
        kind: "linked",
        status: "created",
        warnings: [],
      });
      await expect(
        git(
          repo.dir,
          "config",
          "--get",
          "branch.fix/342-fix-broken-picker.ternIssue"
        )
      ).resolves.toBe(`${url}\n`);
      expect(ghLog()).toStrictEqual([VIEW]);
    });

    it("names the branch fix/ for the Bug issue type", async () => {
      view({ issueType: { name: "Bug" }, labels: [] });
      await expect(
        run(["--issue", url, "--repo", repo.dir, "--no-tab"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker" });
    });

    it("reuses the same branch and worktree on a second run", async () => {
      await run(["--repo", repo.dir, "--issue", url, "--no-tab"]);
      await expect(
        run(["--repo", repo.dir, "--issue", `${url}?tab=comments`, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        path: managedPath("fix-342-fix-broken-picker"),
        status: "reused",
      });
    });

    it("takes an issue number with --repo and a --branch name", async () => {
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          "#342",
          "--branch",
          "custom/name",
          "--no-tab",
        ])
      ).resolves.toMatchObject({ branch: "custom/name", status: "created" });
    });

    it("reuses a local branch of the issue with a different title", async () => {
      await git(repo.dir, "branch", "feat/342-old-title");
      await expect(
        run(["--repo", repo.dir, "--issue", "342", "--no-tab"])
      ).resolves.toMatchObject({ branch: "feat/342-old-title" });
    });

    it("prefers the branch whose ternIssue names the issue to an earlier branch without ternIssue", async () => {
      await git(repo.dir, "branch", "fix/342-mine");
      await git(repo.dir, "config", "branch.fix/342-mine.ternIssue", url);
      await git(repo.dir, "branch", "feat/342-colleague");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-mine" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({ branch: "fix/342-mine", status: "created" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-mine",
        path: managedPath("fix-342-mine"),
        status: "reused",
      });
    });

    it("reuses a --branch that exists", async () => {
      await git(repo.dir, "branch", "custom/existing");
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          url,
          "--branch",
          "custom/existing",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        branch: "custom/existing",
        status: "created",
      });
      await expect(
        git(repo.dir, "config", "--get", "branch.custom/existing.ternIssue")
      ).resolves.toBe(`${url}\n`);
    });

    it("reuses an issue branch that exists only on origin", async () => {
      await repo.pushBranch("feat/342-remote-title");
      await git(repo.dir, "fetch", "origin");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "feat/342-remote-title",
        status: "created",
      });
      await expect(
        git(repo.dir, "config", "--get", "branch.feat/342-remote-title.merge")
      ).resolves.toBe("refs/heads/feat/342-remote-title\n");
    });

    it("reuses an issue branch pushed to origin before its first local fetch", async () => {
      await git(repo.origin, "branch", "feat/342-newly-published", "main");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "feat/342-newly-published",
        status: "created",
      });
      await expect(
        git(
          repo.dir,
          "config",
          "--get",
          "branch.feat/342-newly-published.merge"
        )
      ).resolves.toBe("refs/heads/feat/342-newly-published\n");
    });

    it("reuses the issue branch when the letter case of the repository URL changes", async () => {
      await run(["--repo", repo.dir, "--issue", url, "--no-tab"]);
      ghFixture(
        [
          "issue",
          "view",
          "342",
          "--repo",
          "Virtusize/Aoyama",
          "--json",
          "number,title,labels,issueType,state",
        ],
        JSON.stringify({
          issueType: null,
          labels: [{ name: "BUG" }],
          number: 342,
          state: "OPEN",
          title: "Fix the broken picker",
        })
      );
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          "https://github.com/Virtusize/Aoyama/issues/342",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        path: managedPath("fix-342-fix-broken-picker"),
        status: "reused",
      });
    });

    it("reuses a --branch that exists only on origin", async () => {
      await repo.pushBranch("custom/remote");
      await git(repo.dir, "fetch", "origin");
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          url,
          "--branch",
          "custom/remote",
          "--no-tab",
        ])
      ).resolves.toMatchObject({ branch: "custom/remote", status: "created" });
    });

    it("reuses a branch with no words on the next run", async () => {
      view({ title: "the and !!!" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({ branch: "fix/342", status: "created" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342",
        path: managedPath("fix-342"),
        status: "reused",
      });
    });

    it("does not reuse the branch of an issue with a longer number", async () => {
      await git(repo.dir, "branch", "fix/3420-unrelated");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker" });
    });

    it("warns for a closed issue in a suggestion and in create", async () => {
      view({ state: "CLOSED" });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ warnings: [`issue closed: ${url}`] });
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({ warnings: [`issue closed: ${url}`] });
    });
  });

  describe("ternIssue settings", () => {
    it("fails with git_failed when git cannot read the ternIssue of a related branch", async () => {
      await git(repo.dir, "branch", "feat/342-old");
      await gitShim(
        'if [ "$3 $4" = "config --get" ]; then echo "fatal: bad config line 1" >&2; exit 3; fi'
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).rejects.toMatchObject({
        code: "git_failed",
        message: "fatal: bad config line 1",
      });
    });
  });

  describe("branch names that are taken", () => {
    it("adds -2 when the branch with that name records a different issue", async () => {
      await git(repo.dir, "branch", "fix/342-fix-broken-picker");
      await git(
        repo.dir,
        "config",
        "branch.fix/342-fix-broken-picker.ternIssue",
        "https://github.com/elsewhere/repo/issues/342"
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker-2" });
    });

    it.each([
      "garbage",
      "342",
      "https://github.com/virtusize/aoyama/pull/342",
      "https://github.com/virtusize/aoyama/issues/343",
    ])("does not reuse a branch whose ternIssue is %s", async (association) => {
      await git(repo.dir, "branch", "fix/342-fix-broken-picker");
      await git(
        repo.dir,
        "config",
        "branch.fix/342-fix-broken-picker.ternIssue",
        association
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker-2" });
    });

    it("skips each taken name that records a different issue", async () => {
      const other = "https://github.com/elsewhere/repo/issues/342";
      await git(repo.dir, "branch", "fix/342-fix-broken-picker");
      await git(
        repo.dir,
        "config",
        "branch.fix/342-fix-broken-picker.ternIssue",
        other
      );
      await git(repo.dir, "branch", "fix/342-fix-broken-picker-2");
      await git(
        repo.dir,
        "config",
        "branch.fix/342-fix-broken-picker-2.ternIssue",
        other
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker-3" });
    });

    it("finds the branch of the issue after a branch of a different issue", async () => {
      await git(repo.dir, "branch", "fix/342-a-unrelated");
      await git(
        repo.dir,
        "config",
        "branch.fix/342-a-unrelated.ternIssue",
        "https://github.com/elsewhere/repo/issues/342"
      );
      await git(repo.dir, "branch", "fix/342-z-linked");
      await git(repo.dir, "config", "branch.fix/342-z-linked.ternIssue", url);
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-z-linked" });
    });

    it("rejects a branch name that git does not accept", async () => {
      await gitShim(
        'if [ "$3 $4 $5" = "check-ref-format --branch fix/342-fix-broken-picker" ]; then exit 1; fi'
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "bad branch name fix/342-fix-broken-picker",
      });
      await expect(
        git(repo.dir, "branch", "--list", "fix/342-*")
      ).resolves.toBe("");
    });

    it("rejects a bad --branch also for a suggestion", async () => {
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          url,
          "--branch",
          "bad..branch",
          "--suggest",
        ])
      ).rejects.toMatchObject({
        code: "bad_args",
        message: "bad branch name bad..branch",
      });
      await expect(
        git(repo.dir, "branch", "--list", "fix/342-*")
      ).resolves.toBe("");
    });

    it("suggests a new branch when git lists no branches", async () => {
      await gitShim('if [ "$3" = "for-each-ref" ]; then exit 0; fi');
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker" });
    });
  });

  describe("issue references", () => {
    it("opens the pull request of a pull request URL", async () => {
      await repo.pushBranch("feature/x");
      ghPrView();
      await expect(
        run([
          "--repo",
          repo.dir,
          "--issue",
          "https://github.com/virtusize/aoyama/pull/7",
          "--no-tab",
        ])
      ).resolves.toMatchObject({
        branch: "feature/x",
        status: "created",
        warnings: [],
      });
    });

    it.each([[["--suggest"]], [["--branch", "custom/name"]]])(
      "rejects %j with a pull request URL",
      async (flags) => {
        await expect(
          run([
            "--repo",
            repo.dir,
            "--issue",
            "https://github.com/virtusize/aoyama/pull/7",
            ...flags,
          ])
        ).rejects.toMatchObject({
          code: "bad_args",
          message: "--branch and --suggest do not apply to a pull request URL",
        });
        expect(ghLog()).toStrictEqual([]);
      }
    );

    it.each([
      [["--issue", "342"], "an issue number needs --repo"],
      [["--issue", "garbage"], "bad issue reference garbage"],
      [["--suggest"], "--suggest needs --issue"],
      [
        ["--issue", url, "--new"],
        "--issue does not combine with --pr or --new",
      ],
      [
        ["--issue", url, "--pr", "7"],
        "--issue does not combine with --pr or --new",
      ],
      [["--repo", "."], "pass one of --branch, --pr or --issue"],
    ])("rejects %j", async (args, message) => {
      await expect(run(args)).rejects.toMatchObject({
        code: "bad_args",
        message,
      });
      expect(ghLog()).toStrictEqual([]);
    });

    it("gives not_cloned for a repository with no clone, and clones nothing", async () => {
      const clone = path.join(cloneRoot, "virtusize", "aoyama");
      await expect(run(["--issue", url, "--suggest"])).rejects.toMatchObject({
        code: "not_cloned",
        extra: { path: clone, repo: "virtusize/aoyama" },
        message: `virtusize/aoyama is not cloned at ${clone}`,
      });
      expect(ghLog()).toStrictEqual([]);
      expect(existsSync(clone)).toBeFalsy();
    });

    it("uses the --repo whose origin matches without the clone root", async () => {
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ repo: repo.dir });
      expect(
        existsSync(path.join(cloneRoot, "virtusize", "aoyama"))
      ).toBeFalsy();
    });

    it.each(["absent", "mismatched", "non-github"])(
      "finds the clone in the clone root when --repo is %s",
      async (source) => {
        const cloned = path.join(cloneRoot, "virtusize", "aoyama");
        mkdirSync(path.dirname(cloned), { recursive: true });
        await git(cloneRoot, "clone", "--quiet", repo.origin, cloned);

        if (source !== "absent") {
          const origin =
            source === "mismatched"
              ? "https://github.com/elsewhere/repo.git"
              : "https://gitlab.com/virtusize/aoyama.git";

          await gitShim(
            `if [ "$2" = "${repo.dir}" ] && [ "$3 $4 $5" = "remote get-url origin" ]; then echo '${origin}'; exit 0; fi`
          );
        }

        await expect(
          run([
            ...(source === "absent" ? [] : ["--repo", repo.dir]),
            "--issue",
            url,
            "--suggest",
          ])
        ).resolves.toMatchObject({ repo: cloned });
        expect(ghLog()).toStrictEqual([VIEW]);
      }
    );

    it("gives not_cloned for a --repo of a different repository, and clones nothing", async () => {
      await useGithubOrigin("https://github.com/elsewhere/repo.git");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).rejects.toMatchObject({
        code: "not_cloned",
        extra: {
          path: path.join(cloneRoot, "virtusize", "aoyama"),
          repo: "virtusize/aoyama",
        },
      });
      expect(ghLog()).toStrictEqual([]);
    });

    it("gives not_cloned and keeps a folder at the clone path that is not a clone", async () => {
      const cloned = path.join(cloneRoot, "virtusize", "aoyama");
      mkdirSync(cloned, { recursive: true });
      await expect(run(["--issue", url, "--suggest"])).rejects.toMatchObject({
        code: "not_cloned",
        extra: { path: cloned },
      });
      expect(ghLog()).toStrictEqual([]);
      expect(existsSync(cloned)).toBeTruthy();
    });

    it.each(["", "https://gitlab.com/virtusize/aoyama.git"])(
      "rejects an issue number in a repository without a GitHub origin: %j",
      async (origin) => {
        await gitShim(
          `if [ "$3 $4 $5" = "remote get-url origin" ]; then printf '%s' '${origin}'; exit 0; fi`
        );
        await expect(
          run(["--repo", repo.dir, "--issue", "342", "--suggest"])
        ).rejects.toMatchObject({
          code: "bad_args",
          message: "--issue needs a GitHub origin",
        });
        expect(ghLog()).toStrictEqual([]);
      }
    );
  });

  describe("with ovnfs", () => {
    let mount = "";

    beforeEach(() => {
      mount = useOvnfs();
    });

    it.each([
      [[]],
      [["--branch", "x"]],
      [["--pr", "1", "--branch", "x"]],
      [["--suggest"]],
      [["--issue", url, "--new"]],
    ])(
      "checks the flags %j before ovnfs ls, which then does not run",
      async (args) => {
        vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
        await expect(run(args)).rejects.toMatchObject({ code: "bad_args" });
        expect(ovnfsLog()).toStrictEqual([]);
      }
    );

    it("lists the checkouts once for create --issue", async () => {
      await run(["--repo", repo.dir, "--issue", url, "--no-tab"]);
      expect(ovnfsLog().filter((line) => line === "ls --json")).toStrictEqual([
        "ls --json",
      ]);
    });

    it("records ternIssue in the git config of the checkout, not of the main checkout", async () => {
      const checkout = path.join(mount, "aoyama-fix-342-fix-broken-picker");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--no-tab"])
      ).resolves.toMatchObject({
        branch: "fix/342-fix-broken-picker",
        kind: "checkout",
        path: checkout,
      });
      await expect(
        git(
          checkout,
          "config",
          "--get",
          "branch.fix/342-fix-broken-picker.ternIssue"
        )
      ).resolves.toBe(`${url}\n`);
      await expect(
        gitSucceeds(
          repo.dir,
          "config",
          "--get",
          "branch.fix/342-fix-broken-picker.ternIssue"
        )
      ).resolves.toBeFalsy();
    });

    it("suggests the branch that only a managed checkout of its name holds", async () => {
      await checkoutOn("aoyama-feat-342-old", "feat/342-old");
      const before = ovnfsLog().length;
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "feat/342-old" });
      expect(ovnfsLog().slice(before)).toStrictEqual(["ls --json"]);
    });

    it("does not count a branch that a managed checkout switched away from", async () => {
      const checkout = await checkoutOn("aoyama-feat-342-old", "feat/342-old");
      await git(checkout, "switch", "--quiet", "-c", "other");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker" });
    });

    it("counts the branch of a managed checkout whatever the name of the checkout", async () => {
      await checkoutOn("aoyama-work", "feat/342-old");
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "feat/342-old" });
    });

    it("adds no branch for a detached managed checkout, also one named for a branch null", async () => {
      await addFakeCheckout(repo.dir, "aoyama-null");

      const checkout = await checkoutOn(
        "aoyama-fix-342-fix-broken-picker",
        "fix/342-fix-broken-picker"
      );

      await git(
        checkout,
        "config",
        "branch.fix/342-fix-broken-picker.ternIssue",
        "https://github.com/elsewhere/repo/issues/342"
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker-2" });
    });

    it("reads ternIssue of a checkout branch in the checkout", async () => {
      const checkout = await checkoutOn(
        "aoyama-fix-342-fix-broken-picker",
        "fix/342-fix-broken-picker"
      );

      await git(
        checkout,
        "config",
        "branch.fix/342-fix-broken-picker.ternIssue",
        "https://github.com/elsewhere/repo/issues/342"
      );
      await expect(
        run(["--repo", repo.dir, "--issue", url, "--suggest"])
      ).resolves.toMatchObject({ branch: "fix/342-fix-broken-picker-2" });
    });
  });
});
