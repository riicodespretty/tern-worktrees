import { existsSync } from "node:fs";
import path from "node:path";

import { failed, useCliSandbox } from "@test/blackbox.test-utils.ts";
import {
  runCreate,
  setUpCreate,
  worktreePaths,
} from "@test/create.test-utils.ts";
import type { CreateSetup } from "@test/create.test-utils.ts";
import {
  ghLog,
  ghPrView,
  managedPath,
  prepareRepos,
  tempDir,
  useGithubOrigin,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

const ISSUE_URL = "https://github.com/virtusize/aoyama/issues/342";

const PR_URL = "https://github.com/virtusize/aoyama/pull/7";

let setup: CreateSetup;

describe("tern-wt create flags", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useCliSandbox();
  });

  it.each([
    [
      "no --repo without --issue",
      ["--branch", "feature/x"],
      "--repo is required",
    ],
    [
      "none of --branch, --pr and --issue",
      ["--repo", "<plain>"],
      "pass one of --branch, --pr or --issue",
    ],
    [
      "--pr with --branch",
      ["--repo", "<plain>", "--pr", "7", "--branch", "feature/x"],
      "pass one of --branch, --pr or --issue",
    ],
    [
      "--new with --pr",
      ["--repo", "<plain>", "--pr", "7", "--new"],
      "--new does not apply to --pr",
    ],
    [
      "the pull request number 07",
      ["--repo", "<plain>", "--pr", "07"],
      "bad pull request number 07",
    ],
    [
      "the pull request number 7x",
      ["--repo", "<plain>", "--pr", "7x"],
      "bad pull request number 7x",
    ],
    [
      "--issue with --pr",
      ["--issue", ISSUE_URL, "--pr", "7"],
      "--issue does not combine with --pr or --new",
    ],
    [
      "--issue with --new",
      ["--issue", ISSUE_URL, "--new"],
      "--issue does not combine with --pr or --new",
    ],
    [
      "--suggest without --issue",
      ["--repo", "<plain>", "--suggest"],
      "--suggest needs --issue",
    ],
    [
      "an issue number without --repo",
      ["--issue", "342"],
      "an issue number needs --repo",
    ],
    ["a bad issue text", ["--issue", "garbage"], "bad issue reference garbage"],
  ])(
    "fails with bad_args for %s, and runs no gh",
    async (_name, args, message) => {
      const plain = tempDir("plain");
      const filled = args.map((arg) => (arg === "<plain>" ? plain : arg));
      await expect(runCreate(...filled)).resolves.toStrictEqual(
        failed("bad_args", message)
      );
      expect(ghLog()).toStrictEqual([]);
    }
  );

  it.each([
    ["an unknown flag", ["--nope"], "Unknown option '--nope'"],
    [
      "a stray positional",
      ["--branch", "feature/x", "extra"],
      "Unexpected argument 'extra'. This command does not take positional arguments",
    ],
  ])("fails with bad_args that quotes %s", async (_name, args, message) => {
    await expect(runCreate(...args)).resolves.toStrictEqual(
      failed("bad_args", message)
    );
  });
});

describe("tern-wt create arguments in a repository", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
  });

  it("fails with bad_args for --pr in a repository with no GitHub origin, and runs no gh", async () => {
    await expect(
      runCreate("--repo", setup.repo.dir, "--pr", "123", "--no-tab")
    ).resolves.toStrictEqual(failed("bad_args", "--pr needs a GitHub origin"));
    expect(ghLog()).toStrictEqual([]);
  });

  it("fails with bad_args for an issue number in a repository with no GitHub origin, and runs no gh", async () => {
    await expect(
      runCreate("--repo", setup.repo.dir, "--issue", "342", "--suggest")
    ).resolves.toStrictEqual(
      failed("bad_args", "--issue needs a GitHub origin")
    );
    expect(ghLog()).toStrictEqual([]);
  });

  it.each([[["--suggest"]], [["--branch", "custom/name"]]])(
    "fails with bad_args for %j with a pull request URL, and runs no gh",
    async (flags) => {
      await useGithubOrigin();
      ghPrView();
      await expect(
        runCreate("--repo", setup.repo.dir, "--issue", PR_URL, ...flags)
      ).resolves.toStrictEqual(
        failed(
          "bad_args",
          "--branch and --suggest do not apply to a pull request URL"
        )
      );
      expect(ghLog()).toStrictEqual([]);
    }
  );

  it.each(["bad..name", "-x", "HEAD"])(
    "fails with bad_args for the branch name %s that git rejects, and adds no worktree",
    async (name) => {
      await expect(
        runCreate(
          "--repo",
          setup.repo.dir,
          `--branch=${name}`,
          "--new",
          "--no-tab"
        )
      ).resolves.toStrictEqual(failed("bad_args", `bad branch name ${name}`));
      await expect(worktreePaths(setup.repo.dir)).resolves.toStrictEqual([
        setup.repo.dir,
      ]);
      expect(existsSync(path.dirname(managedPath("x")))).toBeFalsy();
    }
  );
});
