import { cpSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  git,
  gitShim,
  logGitCalls,
  readLog,
  tempDir,
  tmpRepo,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/list/list.ts";
import {
  addWorktree,
  setUpList,
  worktreeRootDir,
} from "@/commands/list/test/list.test-utils.ts";

let repo: RepoFixture;

describe("list command with a worktree that git cannot read", () => {
  beforeEach(async () => {
    ({ repo } = await setUpList());
  });

  it("lists a worktree whose changes git cannot count with 0 changes and a warning, and with --repo runs no git in the worktrees of other repos", async () => {
    const other = await tmpRepo("maui");
    const mine = await addWorktree(repo, "feature-x", "-b", "feature/x");
    const broken = await addWorktree(other, "feature-y", "-b", "feature/y");

    const index = await git(
      broken,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index"
    );

    writeFileSync(index.trim(), "not an index");
    writeFileSync(path.join(broken, "junk.txt"), "x\n");

    const listed = {
      branch: "feature/x",
      changed: 0,
      dirty: false,
      kind: "linked",
      owner: "tern",
      path: mine,
      repo: repo.dir,
    };

    await expect(run([])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [
        `changed files not counted in ${broken}: fatal: ${index.trim()}: index file smaller than expected`,
      ],
      worktrees: [
        listed,
        {
          branch: "feature/y",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: broken,
          repo: other.dir,
        },
      ],
    });
    const log = await logGitCalls();
    await expect(run(["--repo", repo.dir])).resolves.toStrictEqual({
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [],
      worktrees: [listed],
    });
    expect(readLog(log).filter((call) => call.includes(broken))).toStrictEqual(
      []
    );
  });

  it("counts the changes without the submodules of a worktree with a broken submodule .git file, and warns", async () => {
    const sub = await tmpRepo("sub");
    await git(
      repo.dir,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "--quiet",
      "add",
      sub.dir,
      "sub"
    );
    await git(repo.dir, "commit", "--quiet", "-m", "add sub");
    await git(repo.dir, "push", "--quiet", "origin", "main");
    const clean = await addWorktree(repo, "feature-x", "-b", "feature/x");
    const broken = await addWorktree(repo, "feature-y", "-b", "feature/y");
    cpSync(path.join(repo.dir, "sub"), path.join(broken, "sub"), {
      recursive: true,
    });
    writeFileSync(path.join(broken, "junk.txt"), "x\n");

    const expected = {
      checkoutRoot: null,
      root: worktreeRootDir(),
      warnings: [
        expect.stringMatching(
          /^changed files not counted in .+: fatal: (?:not a git repository: sub\/\.\.\/\.git\/modules\/sub|gitfile does not point to a valid repository: sub\/\.git)$/u
        ),
      ],
      worktrees: [
        {
          branch: "feature/x",
          changed: 0,
          dirty: false,
          kind: "linked",
          owner: "tern",
          path: clean,
          repo: repo.dir,
        },
        {
          branch: "feature/y",
          changed: 1,
          dirty: true,
          kind: "linked",
          owner: "tern",
          path: broken,
          repo: repo.dir,
        },
      ],
    };

    const listed = await run([]);
    expect(listed).toStrictEqual(expected);
    expect(listed.warnings[0]).toContain(
      `changed files not counted in ${broken}: fatal: `
    );
    const byRepo = await run(["--repo", repo.dir]);
    expect(byRepo).toStrictEqual(expected);
    expect(byRepo.warnings[0]).toContain(
      `changed files not counted in ${broken}: fatal: `
    );
  });
});

/**
 * Adds a worktree for each name, one after the other, and gives their folders in the order of `names`.
 *
 * @param names - The names that make the folder and branch of each worktree.
 * @returns The folders of the new worktrees in the order of `names`.
 */
const addWorktrees = async (names: string[]): Promise<string[]> =>
  names.length === 0
    ? []
    : [
        await addWorktree(
          repo,
          `worktree-${names[0]}`,
          "-b",
          `branch-${names[0]}`
        ),
        ...(await addWorktrees(names.slice(1))),
      ];

describe("list command with many worktrees", () => {
  beforeEach(async () => {
    ({ repo } = await setUpList());
  });

  it("reads at most 8 worktrees at a time and keeps the order of the walk", async () => {
    const dirs = await addWorktrees(
      Array.from({ length: 12 }, (_, index) => String(index).padStart(2, "0"))
    );

    const log = path.join(tempDir("concurrent-reads"), "reads.log");
    await gitShim(`printf 'start\\n' >> '${log}'
sleep 0.15
printf 'end\\n' >> '${log}'`);
    const result = await run(["--all"]);
    let open = 0;
    let peak = 0;

    for (const event of readLog(log)) {
      open += event === "start" ? 1 : -1;
      peak = Math.max(peak, open);
    }

    expect(result.worktrees.map((worktree) => worktree.path)).toStrictEqual(
      dirs
    );
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(open).toBe(0);
  });
});
