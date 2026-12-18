import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  ghFixture,
  tempDir,
  tmpRepo,
  useGithubOrigin,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture } from "@test/sandbox.test-utils.ts";

/** The URL of issue 342 of `virtusize/aoyama`. */
export const url = "https://github.com/virtusize/aoyama/issues/342";

/** The line that the fake `gh` logs for the view of issue 342. */
export const VIEW =
  "issue view 342 --repo virtusize/aoyama --json number,title,labels,issueType,state";

/**
 * Makes the fake `gh issue view 342` answer with an open bug, with the fields of `extra` on top.
 *
 * @param extra - The fields that replace the fields of the open bug.
 */
export const view = (extra = {}): void => {
  ghFixture(
    [
      "issue",
      "view",
      "342",
      "--repo",
      "virtusize/aoyama",
      "--json",
      "number,title,labels,issueType,state",
    ],
    JSON.stringify({
      issueType: null,
      labels: [{ name: "BUG" }],
      number: 342,
      state: "OPEN",
      title: "Fix the broken picker",
      ...extra,
    })
  );
};

/**
 * Makes the sandbox, a clone root in the options file, and the repository `aoyama` with a GitHub origin, and makes `gh` answer with issue 342.
 * Call it in `beforeEach`.
 *
 * @returns The clone root and the repository.
 */
export const setUpIssue = async (): Promise<{
  cloneRoot: string;
  repo: RepoFixture;
}> => {
  const { pluginData } = useSandbox();
  const cloneRoot = tempDir("clones");
  writeFileSync(
    path.join(pluginData, "config.json"),
    JSON.stringify({ cloneRoot })
  );
  const repo = await tmpRepo("aoyama");
  await useGithubOrigin();
  view();

  return { cloneRoot, repo };
};
