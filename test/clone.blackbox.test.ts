import { mkdirSync, statSync } from "node:fs";
import path from "node:path";

import {
  failed,
  initRepo,
  runCli,
  succeeded,
  useCloneRoot,
  writeOptions,
} from "@test/blackbox.test-utils.ts";
import type { Sandbox } from "@test/sandbox.test-utils.ts";
import { ghFixture, ghLog, tempDir } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const NEEDS_ONE = "clone needs one <owner/name>";

let sandbox: Sandbox;
let cloneRoot: string;

const cloneMeX = async () => {
  const result = await runCli(["clone", "me/x"]);

  return { gh: ghLog(), result };
};

const conflictWithoutGh = (dest: string) => ({
  gh: [],
  result: failed("path_conflict", `${dest} exists and is not a clone of me/x`, {
    path: dest,
  }),
});

describe("tern-wt clone", () => {
  beforeEach(() => {
    ({ cloneRoot, sandbox } = useCloneRoot());
  });

  it.each([
    [[]],
    [["me/x", "me/y"]],
    [["me"]],
    [["me/x/y"]],
    [["x/.."]],
    [["me/.."]],
    [[".me/x"]],
    [["--", "-me/x"]],
    [["me/-x"]],
    [["me/x y"]],
  ])("fails with bad_args for %j and runs no gh", async (args) => {
    await expect(runCli(["clone", ...args])).resolves.toStrictEqual(
      failed("bad_args", NEEDS_ONE)
    );
    expect(ghLog()).toStrictEqual([]);
  });

  it.each([
    ["my-org.1/repo_name.js", "my-org.1", "repo_name.js"],
    ["me/.github", "me", ".github"],
    ["me/_x", "me", "_x"],
  ])(
    "clones %s with gh repo clone into <cloneRoot>/<owner>/<name>",
    async (nameWithOwner, owner, name) => {
      const dest = path.join(cloneRoot, owner, name);
      ghFixture(["repo", "clone", nameWithOwner, dest], "");
      await expect(runCli(["clone", nameWithOwner])).resolves.toStrictEqual(
        succeeded({ cloned: true, root: dest })
      );
      expect(ghLog()).toStrictEqual([`repo clone ${nameWithOwner} ${dest}`]);
    }
  );

  it("gives cloned false for a clone that exists and runs no gh", async () => {
    const dest = path.join(cloneRoot, "me", "x");
    await initRepo(dest, "git@github.com:me/x.git");
    await expect(runCli(["clone", "me/x"])).resolves.toStrictEqual(
      succeeded({ cloned: false, root: dest })
    );
    expect(ghLog()).toStrictEqual([]);
  });

  it("fails with path_conflict for a folder at the clone path and runs no gh", async () => {
    const dest = path.join(cloneRoot, "me", "x");
    mkdirSync(dest, { recursive: true });
    await expect(cloneMeX()).resolves.toStrictEqual(conflictWithoutGh(dest));
  });

  it("fails with path_conflict for a clone of a different repository at the clone path and runs no gh", async () => {
    const dest = path.join(cloneRoot, "me", "x");
    await initRepo(dest, "git@github.com:me/y.git");
    await expect(cloneMeX()).resolves.toStrictEqual(conflictWithoutGh(dest));
  });

  it("makes the tern-wt folder with mode 700 for a clone in it", async () => {
    const wtHome = path.join(tempDir("fresh"), "tern-wt");
    vi.stubEnv("TERN_WT_HOME", wtHome);
    const dest = path.join(wtHome, "clones", "me", "x");
    writeOptions(
      sandbox,
      JSON.stringify({ cloneRoot: path.join(wtHome, "clones") })
    );
    ghFixture(["repo", "clone", "me/x", dest], "");
    await expect(runCli(["clone", "me/x"])).resolves.toStrictEqual(
      succeeded({ cloned: true, root: dest })
    );
    expect(statSync(wtHome).mode.toString(8).slice(-3)).toBe("700");
  });

  it("fails with gh_failed when gh repo clone fails", async () => {
    await expect(runCli(["clone", "me/x"])).resolves.toStrictEqual(
      failed("gh_failed", "fake gh: no fixture")
    );
  });
});
