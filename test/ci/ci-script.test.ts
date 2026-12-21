import { execFile, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const SCRIPT = path.resolve(import.meta.dirname, "../../scripts/ci.sh");

const USAGE =
  "usage: sh scripts/ci.sh [--print-groups] --all | <base> <head>\n";

const ALL = "check test luau prose";

const ROWS = [
  { groups: "check", paths: [] },
  { groups: "check", paths: ["LICENSE", ".gitflow", ".vite-hooks/pre-commit"] },
  { groups: "check luau prose", paths: [".gitignore"] },
  { groups: "check prose", paths: ["README.md", "docs/Usage.md", ".vale.ini"] },
  { groups: "check prose", paths: ["styles/Simplify/Words.yml"] },
  {
    groups: "check prose",
    paths: ["styles/config/vocabularies/Base/accept.txt"],
  },
  { groups: "check test prose", paths: ["src/cli/cli.ts"] },
  { groups: "check test prose", paths: ["skills/tern-worktrees/SKILL.md"] },
  { groups: "check test prose", paths: ["vitest.config.ts"] },
  { groups: "check test prose", paths: ["vite.config.ts", "oxlint.config.ts"] },
  {
    groups: "check test",
    paths: ["tsconfig.json", "plugin.toml", "bin/tern-wt"],
  },
  { groups: "check test", paths: ["stryker.config.json"] },
  { groups: "check test luau", paths: ["test/fixtures/contract/argv.json"] },
  { groups: "check luau", paths: ["window.luau", "host.luau"] },
  { groups: "check test luau", paths: ["lib/hotkeys.luau"] },
  { groups: "check test luau", paths: ["-lib/old.luau"] },
  { groups: "check test luau", paths: ["test/luau/tab.test.luau"] },
  { groups: "check test luau", paths: ["selene.toml"] },
  { groups: "check test luau", paths: ["stylua.toml"] },
  { groups: "check luau", paths: ["tern.yml"] },
  { groups: "check luau", paths: [".luaurc"] },
  { groups: "check luau", paths: [".styluaignore"] },
  { groups: "check luau prose", paths: ["window.luau", "docs/a.md"] },
  { groups: ALL, paths: ["package.json"] },
  { groups: ALL, paths: ["bun.lock"] },
  { groups: ALL, paths: ["patches/@vvago%2Fvale@3.24.0.patch"] },
  { groups: ALL, paths: [".github/workflows/ci.yml"] },
  { groups: ALL, paths: [".github/actions/setup/action.yml"] },
  { groups: ALL, paths: ["scripts/check-luau.sh"] },
];

const root = mkdtempSync(path.join(realpathSync(tmpdir()), "ci-script-"));
const repo = path.join(root, "repo");
const bin = path.join(root, "bin");

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf-8",
}).trim();

// oxlint-disable-next-line typescript/strict-void-return -- promisify takes the callback API of execFile.
const execFileAsync = promisify(execFile);

const run = async (args: string[], env: Record<string, string> = {}) => {
  const options = {
    cwd: repo,
    env: { ...env, PATH: `${bin}:${process.env.PATH}` },
  };

  try {
    const { stderr, stdout } = await execFileAsync(
      "/bin/sh",
      [SCRIPT, ...args],
      options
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

const lines = (groups: string) => `${groups.replaceAll(" ", "\n")}\n`;

const commit = (ref: string, changes: string[]) =>
  [
    `commit ${ref}`,
    "committer T <t@example.com> 0 +0000",
    "data 0",
    ...changes,
    "",
  ].join("\n");

describe("scripts/ci.sh", () => {
  beforeAll(() => {
    mkdirSync(repo);
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "vp"),
      '#!/bin/sh\necho "vp $*"\n[ "$*" != "$FAIL" ]\n',
      { mode: 0o755 }
    );

    const stream = [
      commit("refs/heads/base", ["M 100644 inline lib/old.luau", "data 0"]),
      ...ROWS.map(({ paths }, i) =>
        commit(`refs/rows/${i}`, [
          "from refs/heads/base",
          ...paths.map((p) =>
            p.startsWith("-")
              ? `D ${p.slice(1)}`
              : `M 100644 inline ${p}\ndata 0`
          ),
        ])
      ),
    ];

    const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
    execFileSync(GIT, ["init", "--quiet"], { cwd: repo, env });
    execFileSync(GIT, ["fast-import", "--quiet"], {
      cwd: repo,
      input: stream.join(""),
      env,
    });
  });

  afterAll(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it.concurrent.each(ROWS.map((row, i) => ({ ...row, i })))(
    "selects $groups for the changed paths $paths",
    async ({ groups, i }) => {
      await expect(
        run(["--print-groups", "refs/heads/base", `refs/rows/${i}`])
      ).resolves.toStrictEqual({
        status: 0,
        stderr: "",
        stdout: lines(groups),
      });
    }
  );

  it.concurrent("selects every group with --all", async () => {
    const result = await run(["--print-groups", "--all"]);

    expect(result.stdout).toBe(lines(ALL));
  });

  it.concurrent.each([
    [],
    ["--all", "HEAD"],
    ["--print-groups"],
    ["nope", "refs/heads/base"],
  ])("refuses the arguments %j with the usage and exit 2", async (...args) => {
    const result = await run(args);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(USAGE);
    expect(result.stdout).toBe("");
  });

  it.concurrent("runs the selected groups at the same time, logs each one, and fails when one fails", async () => {
    const row = ROWS.findIndex((r) => r.groups === "check luau prose");

    await expect(
      run(["refs/heads/base", `refs/rows/${row}`], {
        FAIL: "run lint:prose",
      })
    ).resolves.toStrictEqual({
      status: 1,
      stderr: "",
      stdout: [
        "test: skipped, no changed path selects it",
        "::group::check (exit 0)",
        "vp check",
        "::endgroup::",
        "::group::luau (exit 0)",
        "vp run check:luau",
        "vp run test:luau",
        "::endgroup::",
        "::group::prose (exit 1)",
        "vp run lint:prose",
        "::endgroup::",
        "::error::prose failed with exit 1",
        "",
      ].join("\n"),
    });
  });

  it.concurrent("exits 0 when every selected group passes", async () => {
    const result = await run(["--all"]);

    expect(result.stdout).toContain(
      "::group::test (exit 0)\nvp test --coverage\n::endgroup::\n"
    );
    expect(result.stdout).not.toContain("::error::");
    expect(result.status).toBe(0);
  });
});
