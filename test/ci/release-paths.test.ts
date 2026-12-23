import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { exec } from "@test/harness/global-setup.ts";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const SCRIPT = path.resolve(
  import.meta.dirname,
  "../../scripts/release-paths.sh"
);

const USAGE =
  "usage: sh scripts/release-paths.sh <release|wiki-sync> <base> <head>\n";

const refused = (kind: string, ...paths: string[]) =>
  `${kind}: ${paths.length} paths are not permitted\n${paths.join("\n")}\n`;

const ROWS = [
  {
    kind: "release",
    changes: ["CHANGELOG.md", "plugin.toml"],
    stdout: "",
    status: 0,
  },
  { kind: "release", changes: ["docs/adr/x.md"], stdout: "", status: 0 },
  {
    kind: "release",
    changes: ["src/a.ts"],
    stdout: refused("release", "src/a.ts"),
    status: 1,
  },
  {
    kind: "release",
    changes: ["lib/a.luau"],
    stdout: refused("release", "lib/a.luau"),
    status: 1,
  },
  {
    kind: "release",
    changes: ["CHANGELOG.md", "src/a.ts", "src/b.ts"],
    stdout: refused("release", "src/a.ts", "src/b.ts"),
    status: 1,
  },
  { kind: "wiki-sync", changes: ["docs/Usage.md"], stdout: "", status: 0 },
  {
    kind: "wiki-sync",
    changes: ["README.md"],
    stdout: refused("wiki-sync", "README.md"),
    status: 1,
  },
  { kind: "release", changes: [], stdout: "", status: 0 },
  { kind: "wiki-sync", changes: [], stdout: "", status: 0 },
  {
    kind: "release",
    changes: ["src/a.ts>src/a.md"],
    stdout: refused("release", "src/a.ts"),
    status: 1,
  },
  {
    kind: "wiki-sync",
    changes: ["src/a.ts>docs/a.ts"],
    stdout: refused("wiki-sync", "src/a.ts"),
    status: 1,
  },
] as const;

const root = mkdtempSync(path.join(realpathSync(tmpdir()), "release-paths-"));

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf-8",
}).trim();

const run = async (args: readonly string[]) =>
  await exec("/bin/sh", [SCRIPT, ...args], {
    cwd: root,
    env: { PATH: process.env.PATH },
  });

const change = (spec: string) => {
  const [from, to] = spec.split(">");

  return to ? `R ${from} ${to}\n` : `M 100644 inline ${from}\ndata 5\nhead\n`;
};

const commit = (ref: string, changes: readonly string[]) =>
  [
    `commit ${ref}\ncommitter T <t@example.com> 0 +0000\ndata 0\n`,
    ref === "refs/heads/base" ? "" : "from refs/heads/base\n",
    ...changes,
    "\n",
  ].join("");

describe("the paths that a release branch and wiki-sync can change", () => {
  beforeAll(() => {
    const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

    const base = ["README.md", "src/a.ts"].map(
      (file) => `M 100644 inline ${file}\ndata 5\nbase\n`
    );

    const stream = [
      commit("refs/heads/base", base),
      ...ROWS.map(({ changes }, i) =>
        commit(`refs/rows/${i}`, changes.map(change))
      ),
    ];

    execFileSync(GIT, ["init", "--quiet"], { cwd: root, env });
    execFileSync(GIT, ["fast-import", "--quiet"], {
      input: stream.join(""),
      cwd: root,
      env,
    });
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it.concurrent.each(ROWS.map((row, i) => ({ ...row, i })))(
    "$kind with the changes $changes prints $stdout",
    async ({ i, kind, status, stdout }) => {
      await expect(
        run([kind, "base", `refs/rows/${i}`])
      ).resolves.toStrictEqual({ status, stdout, stderr: "" });
    }
  );

  it.concurrent.each([
    ["an unknown kind", ["nope", "base", "refs/rows/2"]],
    ["2 arguments", ["release", "base"]],
    ["an unknown commit", ["release", "base", "0".repeat(40)]],
  ] as const)("exits 2 with the usage for %s", async (_title, args) => {
    await expect(run(args)).resolves.toStrictEqual({
      status: 2,
      stderr: USAGE,
      stdout: "",
    });
  });
});
