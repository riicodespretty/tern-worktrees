import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  ghLog,
  ghPrView,
  git,
  gitShim,
  ovnfsLog,
  prepareRepos,
  useGithubOrigin,
  useOvnfs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { run } from "@/commands/create/create.ts";
import {
  setUpIssue,
  url,
  VIEW,
} from "@/commands/create/test/create-issue.test-utils.ts";
import { git as gitTool } from "@/git/git.ts";

let repo: RepoFixture;
let cloneRoot = "";

const checkoutOn = async (name: string, branch: string) => {
  const checkout = await addFakeCheckout(repo.dir, name);
  await git(checkout, "switch", "--quiet", "-c", branch);

  return checkout;
};

describe("create --issue", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    ({ cloneRoot, repo } = await setUpIssue());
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
        gitTool.ok([
          "-C",
          repo.dir,
          "config",
          "--get",
          "branch.fix/342-fix-broken-picker.ternIssue",
        ])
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
