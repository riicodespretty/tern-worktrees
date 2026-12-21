import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { exec } from "@test/harness/global-setup.ts";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const SCRIPT = path.resolve(
  import.meta.dirname,
  "../../scripts/mutation-shard.sh"
);

const USAGE = "usage: sh scripts/mutation-shard.sh <index> <count>\n";

const CONFIG = JSON.stringify({
  mutate: ["src/**/*.ts", "!src/bin.ts", "!src/**/test/**"],
});

const SIZES = {
  "src/also-small.ts": 10,
  "src/bin.ts": 90,
  "src/git/big.ts": 30,
  "src/git/test/big.test.ts": 80,
  "src/list.luau": 70,
  "src/list.ts": 20,
  "src/small.ts": 10,
  "untracked/src/huge.ts": 99,
};

const ROWS = [
  [0, 1, "src/git/big.ts,src/list.ts,src/also-small.ts,src/small.ts"],
  [0, 2, "src/git/big.ts,src/also-small.ts"],
  [1, 2, "src/list.ts,src/small.ts"],
  [3, 4, "src/small.ts"],
  [4, 5, ""],
] as const;

const root = mkdtempSync(path.join(realpathSync(tmpdir()), "mutation-shard-"));

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf-8",
}).trim();

const run = async (args: readonly string[]) =>
  await exec("/bin/sh", [SCRIPT, ...args], {
    cwd: root,
    env: { PATH: process.env.PATH },
  });

describe("the files of one shard of a full mutation run", () => {
  beforeAll(() => {
    const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

    for (const [file, size] of Object.entries(SIZES)) {
      mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(root, file), "x".repeat(size));
    }

    writeFileSync(path.join(root, "stryker.config.json"), CONFIG);
    execFileSync(GIT, ["init", "--quiet"], { cwd: root, env });
    execFileSync(GIT, ["add", "--", "src", "stryker.config.json"], {
      cwd: root,
      env,
    });
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it.concurrent.each(ROWS)(
    "shard %d of %d holds %s",
    async (index, count, files) => {
      await expect(run([String(index), String(count)])).resolves.toStrictEqual({
        status: 0,
        stderr: "",
        stdout: `${files}\n`,
      });
    }
  );

  it.concurrent.each([
    ["no argument", []],
    ["an index that is the count", ["2", "2"]],
    ["an index below 0", ["-1", "2"]],
    ["an index that is no number", ["a", "2"]],
    ["a count that is no number", ["0", "b"]],
    ["3 arguments", ["0", "2", "3"]],
  ] as const)("exits 2 with the usage for %s", async (_title, args) => {
    await expect(run(args)).resolves.toStrictEqual({
      status: 2,
      stderr: USAGE,
      stdout: "",
    });
  });
});
