import {
  logGitCalls,
  readLog,
  tempDir,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { heldCommits } from "@/git/commits/history.ts";

describe("git reads of commits", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(heldCommits, () => {
    it("gives no commit and runs no git for an empty list", async () => {
      const log = await logGitCalls();
      await expect(heldCommits(tempDir("plain"), [])).resolves.toStrictEqual(
        new Set()
      );
      expect(readLog(log)).toStrictEqual([]);
    });
  });
});
