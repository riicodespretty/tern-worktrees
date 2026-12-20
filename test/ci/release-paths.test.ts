import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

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
  { kind: "release", changes: ["CHANGELOG.md", "plugin.toml"], stdout: "" },
  { kind: "release", changes: ["docs/adr/x.md"], stdout: "" },
  {
    kind: "release",
    changes: ["src/a.ts"],
    stdout: refused("release", "src/a.ts"),
  },
  {
    kind: "release",
    changes: ["lib/a.luau"],
    stdout: refused("release", "lib/a.luau"),
  },
  {
    kind: "release",
    changes: ["CHANGELOG.md", "src/a.ts", "src/b.ts"],
    stdout: refused("release", "src/a.ts", "src/b.ts"),
  },
  { kind: "wiki-sync", changes: ["docs/Usage.md"], stdout: "" },
  {
    kind: "wiki-sync",
    changes: ["README.md"],
    stdout: refused("wiki-sync", "README.md"),
  },
  { kind: "release", changes: [], stdout: "" },
  { kind: "wiki-sync", changes: [], stdout: "" },
  {
    kind: "release",
    changes: ["src/a.ts>src/a.md"],
    stdout: refused("release", "src/a.ts"),
  },
  {
    kind: "wiki-sync",
    changes: ["src/a.ts>docs/a.ts"],
    stdout: refused("wiki-sync", "src/a.ts"),
  },
] as const;

const root = mkdtempSync(path.join(realpathSync(tmpdir()), "release-paths-"));

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf-8",
}).trim();

// oxlint-disable-next-line typescript/strict-void-return -- promisify takes the callback API of execFile.
const execFileAsync = promisify(execFile);

const run = async (args: readonly string[]) => {
  try {
    const { stderr, stdout } = await execFileAsync(
      "/bin/sh",
      [SCRIPT, ...args],
      { cwd: root, env: { PATH: process.env.PATH } }
    );

    return { status: 0, stderr, stdout };
  } catch (error) {
    // SAFETY: the promise rejects with the exit code and the two outputs when the script exits with a status other than 0.
    const { code, stderr, stdout } = error as {
      code: number;
      stderr: string;
      stdout: string;
    };

    return { status: code, stderr, stdout };
  }
};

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
    async ({ i, kind, stdout }) => {
      await expect(
        run([kind, "base", `refs/rows/${i}`])
      ).resolves.toStrictEqual({
        status: stdout === "" ? 0 : 1,
        stderr: "",
        stdout,
      });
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
