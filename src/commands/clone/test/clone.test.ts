import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Sandbox } from "@test/sandbox.test-utils.ts";
import { ghFixture, ghLog } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { run as clone } from "@/commands/clone/clone.ts";
import {
  initRepo,
  setUpCloneRoot,
  useLinkedCloneRoot,
} from "@/commands/clone/test/clone.test-utils.ts";

let sandbox: Sandbox;
let cloneRoot: string;

describe("GitHub repo commands", () => {
  beforeEach(() => {
    ({ cloneRoot, sandbox } = setUpCloneRoot());
  });

  describe(clone, () => {
    it.each([
      ["the same letters", "git@github.com:me/x.git"],
      ["uppercase letters in the owner", "git@github.com:ME/x.git"],
      ["uppercase letters in the name", "https://github.com/me/X.git"],
    ])(
      "reuses a clone whose origin names the repository with %s and runs no gh",
      async (_label, origin) => {
        const dest = path.join(cloneRoot, "me", "x");
        await initRepo(dest, origin);
        await expect(clone(["me/x"])).resolves.toStrictEqual({
          cloned: false,
          root: dest,
        });
        expect(ghLog()).toStrictEqual([]);
      }
    );

    it("reuses a matching clone when the clone root is a symbolic link", async () => {
      const linked = useLinkedCloneRoot();
      await initRepo(
        path.join(cloneRoot, "me", "x"),
        "git@github.com:me/x.git"
      );
      await expect(clone(["me/x"])).resolves.toStrictEqual({
        cloned: false,
        root: path.join(linked, "me", "x"),
      });
      expect(ghLog()).toStrictEqual([]);
    });

    it.each([
      ["a repo with another origin", "git@github.com:me/y.git"],
      ["a repo without an origin", undefined],
    ])("raises path_conflict on %s", async (_label, origin) => {
      const dest = path.join(cloneRoot, "me", "x");
      await initRepo(dest, origin);
      await expect(clone(["me/x"])).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: dest },
      });
      expect(ghLog()).toStrictEqual([]);
    });

    it("raises path_conflict on a plain dir and on a dir inside another repo", async () => {
      const plain = path.join(cloneRoot, "me", "x");
      mkdirSync(plain, { recursive: true });
      await expect(clone(["me/x"])).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: plain },
      });
      await initRepo(
        path.join(cloneRoot, "acme"),
        "git@github.com:acme/tool.git"
      );
      const nested = path.join(cloneRoot, "acme", "tool");
      mkdirSync(nested);
      await expect(clone(["acme/tool"])).rejects.toMatchObject({
        code: "path_conflict",
        message: `${nested} exists and is not a clone of acme/tool`,
      });
    });

    it("clones a missing repo into the clone root", async () => {
      const dest = path.join(cloneRoot, "me", "x");
      ghFixture(["repo", "clone", "me/x", dest], "");
      await expect(clone(["me/x"])).resolves.toStrictEqual({
        cloned: true,
        root: dest,
      });
      expect(ghLog()).toStrictEqual([`repo clone me/x ${dest}`]);
      expect(existsSync(path.dirname(dest))).toBeTruthy();
    });

    it("raises gh_failed when the clone fails", async () => {
      await expect(clone(["me/x"])).rejects.toMatchObject({
        code: "gh_failed",
        message: "fake gh: no fixture",
      });
    });

    it("makes the clone root and the owner dir when they are missing", async () => {
      const nestedRoot = path.join(cloneRoot, "deep", "clones");
      writeFileSync(
        path.join(sandbox.pluginData, "config.json"),
        JSON.stringify({ cloneRoot: nestedRoot })
      );
      const dest = path.join(nestedRoot, "me", "x");
      ghFixture(["repo", "clone", "me/x", dest], "");
      await expect(clone(["me/x"])).resolves.toStrictEqual({
        cloned: true,
        root: dest,
      });
      expect(existsSync(path.dirname(dest))).toBeTruthy();
    });

    it.each([
      [[]],
      [["me"]],
      [["me/x/y"]],
      [["/x"]],
      [["me/"]],
      [["me/x", "me/y"]],
      [["../x"]],
      [["x/.."]],
      [["../.."]],
      [["./x"]],
      [["me/."]],
      [["me/.."]],
      [[".me/x"]],
      [["--", "-me/x"]],
      [["me/-x"]],
      [["--", "--depth=1/x"]],
      [["me/x y"]],
    ])("raises bad_args on %j and runs no gh", async (args) => {
      await expect(clone(args)).rejects.toMatchObject({
        code: "bad_args",
        message: "clone needs one <owner/name>",
      });
      expect(ghLog()).toStrictEqual([]);
    });

    it.each([
      ["my-org.1/repo_name.js", "my-org.1", "repo_name.js"],
      ["me/.github", "me", ".github"],
      ["me/_x", "me", "_x"],
    ])("accepts %s", async (nameWithOwner, owner, name) => {
      const dest = path.join(cloneRoot, owner, name);
      ghFixture(["repo", "clone", nameWithOwner, dest], "");
      await expect(clone([nameWithOwner])).resolves.toStrictEqual({
        cloned: true,
        root: dest,
      });
    });
  });
});
