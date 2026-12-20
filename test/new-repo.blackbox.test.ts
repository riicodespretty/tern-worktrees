import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  failed,
  runCli,
  succeeded,
  useCloneRoot,
} from "@test/blackbox.test-utils.ts";
import { ghFixture, ghLog } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

const NEEDS_ONE = "new-repo needs one <owner/name>";
const NEEDS_VISIBILITY = "new-repo needs --visibility private or public";

let cloneRoot: string;

describe("tern-wt new-repo", () => {
  beforeEach(() => {
    ({ cloneRoot } = useCloneRoot());
  });

  it.each([
    ["a bad name", ["mex", "--visibility", "private"], NEEDS_ONE],
    ["no name", ["--visibility", "private"], NEEDS_ONE],
    ["no --visibility", ["me/x"], NEEDS_VISIBILITY],
    [
      "a bad --visibility",
      ["me/x", "--visibility", "internal"],
      NEEDS_VISIBILITY,
    ],
  ])(
    "fails with bad_args for %s and runs no gh",
    async (_label, args, message) => {
      await expect(runCli(["new-repo", ...args])).resolves.toStrictEqual(
        failed("bad_args", message)
      );
      expect(ghLog()).toStrictEqual([]);
    }
  );

  it("fails with path_conflict for a taken clone path and runs no gh repo create", async () => {
    const dest = path.join(cloneRoot, "me", "x");
    mkdirSync(dest, { recursive: true });
    await expect(
      runCli(["new-repo", "me/x", "--visibility", "private"])
    ).resolves.toStrictEqual(
      failed("path_conflict", `${dest} exists and is not a clone of me/x`, {
        path: dest,
      })
    );
    expect(ghLog()).toStrictEqual([]);
  });

  it.each(["private", "public"])(
    "runs gh repo create with --%s and a README, then gh repo clone",
    async (visibility) => {
      const dest = path.join(cloneRoot, "me", "x");
      ghFixture(
        ["repo", "create", "me/x", `--${visibility}`, "--add-readme"],
        ""
      );
      ghFixture(["repo", "clone", "me/x", dest], "");
      await expect(
        runCli(["new-repo", "me/x", "--visibility", visibility])
      ).resolves.toStrictEqual(
        succeeded({ nameWithOwner: "me/x", root: dest })
      );
      expect(ghLog()).toStrictEqual([
        `repo create me/x --${visibility} --add-readme`,
        `repo clone me/x ${dest}`,
      ]);
    }
  );

  it("fails with gh_failed when gh repo create fails, and clones nothing", async () => {
    await expect(
      runCli(["new-repo", "me/x", "--visibility", "private"])
    ).resolves.toStrictEqual(failed("gh_failed", "fake gh: no fixture"));
    expect(ghLog()).toStrictEqual(["repo create me/x --private --add-readme"]);
  });
});
