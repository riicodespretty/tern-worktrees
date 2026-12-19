import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { prepareTemplate, repoIn } from "@test/git-template.test-utils.ts";
import type { Template } from "@test/git-template.test-utils.ts";
import {
  git,
  ignoreGlobally,
  restoredTemplate,
  tempDir,
  useOmp,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { run } from "@/commands/create/create.ts";

const WITH_FILE = ["-c", "protocol.file.allow=always"];

const CLONED = "cloned";

const SUBMODULES: Template = {
  build: async (tree, fixtureGit) => {
    const repo = await repoIn(tree, "aoyama");

    const [sub, inner] = await Promise.all([
      repoIn(tree, "sub"),
      repoIn(tree, "inner"),
    ]);

    const builtSub = path.join(repo.dir, "lib", "sub");
    await fixtureGit(
      sub.dir,
      ...WITH_FILE,
      "submodule",
      "--quiet",
      "add",
      inner.dir,
      "inner"
    );
    await fixtureGit(sub.dir, "commit", "--quiet", "-m", "add inner");
    await fixtureGit(
      repo.dir,
      ...WITH_FILE,
      "submodule",
      "--quiet",
      "add",
      sub.dir,
      "lib/sub"
    );
    await fixtureGit(
      repo.dir,
      ...WITH_FILE,
      "submodule",
      "--quiet",
      "update",
      "--init",
      "--recursive"
    );
    await fixtureGit(repo.dir, "commit", "--quiet", "-m", "add sub");
    const clonedCommit = await fixtureGit(builtSub, "rev-parse", "HEAD");
    writeFileSync(path.join(builtSub, "later.txt"), "later\n");
    await fixtureGit(builtSub, "add", "later.txt");
    await fixtureGit(builtSub, "commit", "--quiet", "-m", "later");
    await fixtureGit(repo.dir, "commit", "--quiet", "-am", "record later");
    await fixtureGit(
      repo.dir,
      "push",
      "--quiet",
      "--force",
      "origin",
      "HEAD:refs/heads/feature/x"
    );
    await fixtureGit(repo.dir, "reset", "--quiet", "--hard", "HEAD~1");
    await fixtureGit(repo.dir, "submodule", "--quiet", "update", "--recursive");
    writeFileSync(path.join(builtSub, ".env"), "BUILD=1\n");
    writeFileSync(path.join(builtSub, "inner", ".env"), "BUILD=2\n");
    writeFileSync(path.join(tree, CLONED), clonedCommit);
  },
  name: "clone-submodules",
};

let repoDir: string;
let mainSub: string;
let cloned: string;

describe("create command in omp clone mode with submodules", () => {
  beforeAll(async () => {
    await prepareTemplate(SUBMODULES);
  });

  beforeEach(async () => {
    useSandbox();
    const tree = await restoredTemplate(SUBMODULES);
    repoDir = path.join(tree, "aoyama", "aoyama");
    mainSub = path.join(repoDir, "lib", "sub");
    cloned = readFileSync(path.join(tree, CLONED), "utf-8");
    await ignoreGlobally(".env");
  });

  it("repairs the submodules that the clone copied: git works in them, at the recorded commits, with the cloned files kept", async () => {
    const base = tempDir("omp-wt");
    useOmp({ base, clone: true });
    const target = path.join(base, "aoyama", "feature-x");
    const targetSub = path.join(target, "lib", "sub");
    await expect(
      run(["--repo", repoDir, "--branch", "feature/x", "--no-tab"])
    ).resolves.toMatchObject({ path: target, status: "created", warnings: [] });

    const [recorded, gitDir] = await Promise.all([
      git(target, "rev-parse", "HEAD:lib/sub"),
      git(target, "rev-parse", "--absolute-git-dir"),
    ]);

    expect(recorded).not.toBe(cloned);
    await expect(
      Promise.all([
        git(target, "status", "--porcelain"),
        git(targetSub, "status", "--porcelain"),
        git(path.join(targetSub, "inner"), "status", "--porcelain"),
        git(targetSub, "rev-parse", "HEAD"),
        git(targetSub, "rev-parse", "--absolute-git-dir"),
        git(mainSub, "rev-parse", "HEAD"),
      ])
    ).resolves.toStrictEqual([
      "",
      "",
      "",
      recorded,
      `${path.join(gitDir.trim(), "modules", "lib", "sub")}\n`,
      cloned,
    ]);
    expect([
      readFileSync(path.join(targetSub, ".env"), "utf-8"),
      readFileSync(path.join(targetSub, "inner", ".env"), "utf-8"),
    ]).toStrictEqual(["BUILD=1\n", "BUILD=2\n"]);
  });
});
