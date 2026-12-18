import { mkdirSync } from "node:fs";
import path from "node:path";

import { ghFixture, ghLog } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { setUpCloneRoot } from "@/commands/clone/test/clone.test-utils.ts";
import { run as newRepo } from "@/commands/new-repo/new-repo.ts";

let cloneRoot: string;

describe("GitHub repo commands", () => {
  beforeEach(() => {
    ({ cloneRoot } = setUpCloneRoot());
  });

  describe(newRepo, () => {
    it.each(["private", "public"])(
      "creates a %s repo and clones it",
      async (visibility) => {
        const dest = path.join(cloneRoot, "me", "x");
        ghFixture(
          ["repo", "create", "me/x", `--${visibility}`, "--add-readme"],
          ""
        );
        ghFixture(["repo", "clone", "me/x", dest], "");
        await expect(
          newRepo(["me/x", "--visibility", visibility])
        ).resolves.toStrictEqual({ nameWithOwner: "me/x", root: dest });
        expect(ghLog()).toStrictEqual([
          `repo create me/x --${visibility} --add-readme`,
          `repo clone me/x ${dest}`,
        ]);
      }
    );

    it("raises gh_failed with the gh message when the create fails", async () => {
      await expect(
        newRepo(["me/x", "--visibility", "private"])
      ).rejects.toMatchObject({
        code: "gh_failed",
        message: "fake gh: no fixture",
      });
      expect(ghLog()).toHaveLength(1);
    });

    it.each([
      [
        ["me/x", "--visibility", "secret"],
        "new-repo needs --visibility private or public",
      ],
      [["me/x"], "new-repo needs --visibility private or public"],
      [["mex", "--visibility", "private"], "new-repo needs one <owner/name>"],
      [["--visibility", "private"], "new-repo needs one <owner/name>"],
      [
        ["../evil", "--visibility", "private"],
        "new-repo needs one <owner/name>",
      ],
      [
        ["--visibility", "private", "--", "--template=evil/x"],
        "new-repo needs one <owner/name>",
      ],
    ])("raises bad_args on %j", async (args, message) => {
      await expect(newRepo(args)).rejects.toMatchObject({
        code: "bad_args",
        message,
      });
      expect(ghLog()).toStrictEqual([]);
    });

    it("raises path_conflict before it creates the GitHub repo when the clone path is taken", async () => {
      const dest = path.join(cloneRoot, "me", "x");
      mkdirSync(dest, { recursive: true });
      ghFixture(["repo", "create", "me/x", "--private", "--add-readme"], "");
      await expect(
        newRepo(["me/x", "--visibility", "private"])
      ).rejects.toMatchObject({ code: "path_conflict", extra: { path: dest } });
      expect(ghLog()).toStrictEqual([]);
    });
  });
});
