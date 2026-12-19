import { appendFileSync } from "node:fs";
import path from "node:path";

import { prepareRepos, tmpRepo, useSandbox } from "@test/sandbox.test-utils.ts";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { gitRun, originFetches } from "@/git/git.ts";

const REF = "refs/remotes/origin/feature/x";

describe(originFetches, () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  it.each([
    [
      "the usual pattern of a clone",
      ["+refs/heads/*:refs/remotes/origin/*"],
      REF,
      true,
    ],
    [
      "a refspec of that one ref",
      ["+refs/heads/feature/x:refs/remotes/origin/feature/x"],
      REF,
      true,
    ],
    [
      "a second refspec of that one ref",
      [
        "+refs/heads/main:refs/remotes/origin/main",
        "refs/heads/feature/x:refs/remotes/origin/feature/x",
      ],
      REF,
      true,
    ],
    [
      "a pattern with text after its *",
      ["+refs/heads/*/head:refs/remotes/origin/*/head"],
      "refs/remotes/origin/feature/head",
      true,
    ],
    [
      "a refspec of a different ref",
      ["+refs/heads/main:refs/remotes/origin/main"],
      REF,
      false,
    ],
    [
      "a refspec of a ref that only starts with the same text",
      ["+refs/heads/main:refs/remotes/origin/main"],
      "refs/remotes/origin/mainline",
      false,
    ],
    [
      "a refspec of a ref that only ends with the same text",
      ["+refs/heads/x:refs/remotes/origin/x"],
      REF,
      false,
    ],
    [
      "a pattern of a different folder",
      ["+refs/heads/*:refs/remotes/upstream/*"],
      REF,
      false,
    ],
    [
      "a pattern whose text after its * the ref lacks",
      ["+refs/heads/*/head:refs/remotes/origin/*/head"],
      REF,
      false,
    ],
    [
      "a pattern whose text before its * the ref lacks",
      ["+refs/heads/*/head:refs/remotes/origin/*/head"],
      "refs/remotes/upstream/feature/head",
      false,
    ],
    [
      "a refspec that has the ref only as its source",
      ["refs/remotes/origin/feature/x:refs/heads/feature/x"],
      REF,
      false,
    ],
    [
      "a pattern with no text for its *",
      ["+refs/heads/x*x:refs/remotes/origin/x*x"],
      "refs/remotes/origin/xx",
      true,
    ],
    [
      "a pattern whose two ends are the same text of the ref",
      ["+refs/heads/x*x:refs/remotes/origin/x*x"],
      "refs/remotes/origin/x",
      false,
    ],
    ["a pattern with no destination", ["refs/remotes/origin/*"], REF, false],
    ["a refspec of that one ref with no destination", [REF], REF, false],
    [
      "a pattern and a refspec that keeps refs out",
      ["+refs/heads/*:refs/remotes/origin/*", "^refs/heads/feature/x"],
      REF,
      false,
    ],
    ["no refspec", [], REF, false],
  ])(
    "tells if the fetch of origin writes a ref, with %s",
    async (_name, specs, ref, expected) => {
      const repo = await tmpRepo();
      await gitRun(repo.dir, "config", "--unset-all", "remote.origin.fetch");
      appendFileSync(
        path.join(repo.dir, ".git", "config"),
        [
          '[remote "origin"]',
          ...specs.map((spec) => `\tfetch = ${spec}`),
          "",
        ].join("\n")
      );
      await expect(originFetches(repo.dir, ref)).resolves.toBe(expected);
    }
  );
});
