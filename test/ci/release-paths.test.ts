import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

const SCRIPT = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "scripts",
  "release-paths.sh"
);

const USAGE =
  "usage: sh scripts/release-paths.sh <release|wiki-sync> <base> <head>\n";

const ENV = {
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  PATH: process.env.PATH,
};

const GIT = execFileSync("/bin/sh", ["-c", "command -v git"], {
  encoding: "utf-8",
  env: ENV,
}).trim();

const folders: string[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync(GIT, args, { cwd, encoding: "utf-8", env: ENV }).trim();

const commit = (cwd: string, files: readonly string[], label: string) => {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), `${file} of the ${label} commit\n`);
  }

  git(cwd, "add", "--all");
  git(cwd, "commit", "--quiet", "--allow-empty", "--message", label);

  return git(cwd, "rev-parse", "HEAD");
};

const repository = (files: readonly string[]) => {
  const cwd = mkdtempSync(path.join(realpathSync(tmpdir()), "release-paths-"));
  folders.push(cwd);
  git(cwd, "init", "--quiet", "--initial-branch=main");
  const base = commit(cwd, ["README.md", "src/a.ts"], "base");
  const head = commit(cwd, files, "head");

  return { base, cwd, head };
};

const renamedRepository = (to: string) => {
  const { base, cwd } = repository([]);
  mkdirSync(path.dirname(path.join(cwd, to)), { recursive: true });
  git(cwd, "mv", "src/a.ts", to);
  git(cwd, "commit", "--quiet", "--message", "rename");

  return { base, cwd, head: git(cwd, "rev-parse", "HEAD") };
};

const runScript = (cwd: string, args: readonly string[]) => {
  const result = spawnSync("/bin/sh", [SCRIPT, ...args], {
    cwd,
    encoding: "utf-8",
    env: ENV,
  });

  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

describe("the paths that a release branch and wiki-sync can change", () => {
  afterEach(() => {
    for (const folder of folders.splice(0)) {
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it.each([
    ["release", ["CHANGELOG.md", "plugin.toml"], 0, ""],
    ["release", ["docs/adr/x.md"], 0, ""],
    [
      "release",
      ["src/a.ts"],
      1,
      "release: 1 paths are not permitted\nsrc/a.ts\n",
    ],
    [
      "release",
      ["lib/a.luau"],
      1,
      "release: 1 paths are not permitted\nlib/a.luau\n",
    ],
    [
      "release",
      ["CHANGELOG.md", "src/a.ts", "src/b.ts"],
      1,
      "release: 2 paths are not permitted\nsrc/a.ts\nsrc/b.ts\n",
    ],
    ["wiki-sync", ["docs/Usage.md"], 0, ""],
    [
      "wiki-sync",
      ["README.md"],
      1,
      "wiki-sync: 1 paths are not permitted\nREADME.md\n",
    ],
    ["release", [], 0, ""],
    ["wiki-sync", [], 0, ""],
  ] as const)(
    "%s with the changed paths %j exits %i",
    (kind, files, status, stdout) => {
      const { base, cwd, head } = repository(files);

      expect(runScript(cwd, [kind, base, head])).toStrictEqual({
        stderr: "",
        status,
        stdout,
      });
    }
  );

  it.each([
    ["release", "src/a.md", "release: 1 paths are not permitted\nsrc/a.ts\n"],
    [
      "wiki-sync",
      "docs/a.ts",
      "wiki-sync: 1 paths are not permitted\nsrc/a.ts\n",
    ],
  ] as const)(
    "%s with src/a.ts renamed to %s exits 1 and names the old path",
    (kind, to, stdout) => {
      const { base, cwd, head } = renamedRepository(to);

      expect(runScript(cwd, [kind, base, head])).toStrictEqual({
        status: 1,
        stderr: "",
        stdout,
      });
    }
  );

  it.each([
    ["an unknown kind", (base: string, head: string) => ["nope", base, head]],
    ["2 arguments", (base: string) => ["release", base]],
    ["an unknown commit", (base: string) => ["release", base, "0".repeat(40)]],
  ] as const)("exits 2 with the usage for %s", (_title, args) => {
    const { base, cwd, head } = repository(["src/a.ts"]);

    expect(runScript(cwd, args(base, head))).toStrictEqual({
      status: 2,
      stderr: USAGE,
      stdout: "",
    });
  });
});
