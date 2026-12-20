import { writeFileSync } from "node:fs";
import path from "node:path";

import { tempDir } from "@test/sandbox.test-utils.ts";
import { describe, expect, it } from "vite-plus/test";

import { sameFile } from "@/worktree/own-commits/same-file.ts";

describe(sameFile, () => {
  it("tells that a file of one full chunk differs from a file with the same bytes and one more", () => {
    const dir = tempDir("same-file");
    const full = Buffer.alloc(64 * 1024, 7);
    writeFileSync(path.join(dir, "left"), full);
    writeFileSync(
      path.join(dir, "right"),
      Buffer.concat([full, Buffer.from([7])])
    );

    expect(
      sameFile(path.join(dir, "left"), path.join(dir, "right"))
    ).toBeFalsy();
  });
});
