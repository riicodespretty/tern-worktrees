import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  git,
  gitShim,
  tmpRepo,
  useOvnfs,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/remove/remove.ts";
import { must } from "@/core/proc.ts";

let sandbox: Sandbox;
let repo: RepoFixture;

/**
 * Gives the main checkout a local `feature/x` at `origin/feature/x`, sets the teardown policy `worktree+branch`, and opens a checkout on `feature/x`.
 *
 * @returns The folder of the new checkout on `feature/x`.
 */
const checkoutOnBranch = async (): Promise<string> => {
  await git(
    repo.dir,
    "branch",
    "--quiet",
    "--no-track",
    "feature/x",
    "origin/feature/x"
  );
  writeFileSync(
    path.join(sandbox.pluginData, "config.json"),
    JSON.stringify({ teardown: "worktree+branch" })
  );
  const dir = await addFakeCheckout(repo.dir, "aoyama-feature-x");
  await git(dir, "switch", "--quiet", "feature/x");

  return dir;
};

describe("remove a checkout: the delete of the branch of the main checkout", () => {
  beforeEach(async () => {
    sandbox = useSandbox();
    repo = await tmpRepo("aoyama");
    await repo.pushBranch("feature/x");
    await git(repo.dir, "fetch", "--quiet", "origin");
    useOvnfs();
    writeTernLs({ work: [] });
  });

  it("keeps the branch and its new commit when the main checkout adds a commit to it during the teardown", async () => {
    const dir = await checkoutOnBranch();
    const tip = await git(repo.dir, "rev-parse", "feature/x");

    const added = await git(
      repo.dir,
      "commit-tree",
      `${tip.trim()}^{tree}`,
      "-p",
      tip.trim(),
      "-m",
      "added during the teardown"
    );

    const realGit = await must(["sh", "-c", "command -v git"], "git_failed");
    const count = path.join(sandbox.tmp, "tip-reads");
    await gitShim(
      `if [ "$2 $3 $5" = "${repo.dir} rev-parse --quiet" ] && [ "$6" = 'refs/heads/feature/x^{commit}' ]; then echo >>'${count}'; ` +
        `if [ "$(wc -l <'${count}')" -ge 2 ]; then '${realGit.trim()}' -C '${repo.dir}' update-ref refs/heads/feature/x ${added.trim()}; fi; fi`
    );
    const result = await run([dir]);
    expect(result).toMatchObject({
      branch: "feature/x",
      branchDeleted: false,
      branchKept: "not_deleted",
      removed: dir,
    });
    expect(result.warnings).toStrictEqual([
      "branch feature/x not deleted: it moved during the teardown",
    ]);
    await expect(git(repo.dir, "rev-parse", "feature/x")).resolves.toBe(added);
  });

  it("keeps the branch, with the refusal of git, when a worktree of the main checkout has it checked out", async () => {
    const dir = await checkoutOnBranch();
    await git(repo.dir, "switch", "--quiet", "feature/x");
    const result = await run([dir]);
    expect(result).toMatchObject({ branchKept: "not_deleted" });
    expect(result.warnings).toStrictEqual([
      expect.stringMatching(
        /^branch feature\/x not deleted: .*used by worktree/u
      ),
    ]);
    await expect(
      git(repo.dir, "rev-parse", "--abbrev-ref", "HEAD")
    ).resolves.toBe("feature/x\n");
  });

  it("keeps the branch that a paused rebase of the main checkout holds, so the rebase can go on", async () => {
    const dir = await checkoutOnBranch();
    await git(repo.dir, "switch", "--quiet", "feature/x");
    vi.stubEnv("GIT_SEQUENCE_EDITOR", "sed -i.bak '1s/^pick/edit/'");
    await git(repo.dir, "rebase", "--quiet", "-i", "--root");
    const result = await run([dir]);
    expect(result).toMatchObject({
      branchDeleted: false,
      branchKept: "not_deleted",
    });
    expect(result.warnings).toStrictEqual([
      expect.stringMatching(
        /^branch feature\/x not deleted: .*used by worktree/u
      ),
    ]);
    await git(repo.dir, "rebase", "--continue");
    await expect(
      git(repo.dir, "rev-parse", "--abbrev-ref", "HEAD")
    ).resolves.toBe("feature/x\n");
  });
});
