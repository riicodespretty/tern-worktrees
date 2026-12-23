import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";

import { mustExec } from "@test/harness/global-setup.ts";
import { copyTemplate } from "@test/harness/repo.ts";
import type { TemplateCopy as Copy, Json } from "@test/harness/repo.ts";
import { beforeAll, describe, expect, it } from "vite-plus/test";

const BIN = path.resolve(import.meta.dirname, "..", "bin", "tern-wt");

interface Row {
  name: string;
  prepare?: (copy: Copy) => Promise<void> | void;
  argv: (copy: Copy) => string[];
  input?: string;
}

interface Success extends Row {
  keys: string[];
}

interface Failure extends Row {
  code: string;
}

const ignoreClosedPipe = (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") {
    throw error;
  }
};

const run = async (row: Row) => {
  const copy = await copyTemplate("plain");

  try {
    await row.prepare?.(copy);
    const env = { ...process.env, ...copy.env };
    const child = spawn(BIN, row.argv(copy), { cwd: copy.root, env });
    child.stdin.on("error", ignoreClosedPipe);
    child.stdin.end(row.input ?? "");

    const [stdout, stderr] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      once(child, "close"),
    ]);

    return { code: child.exitCode, stderr, stdout };
  } finally {
    rmSync(copy.dir, { force: true, recursive: true });
  }
};

const config = (copy: Copy, value: Record<string, Json>) => {
  writeFileSync(
    path.join(copy.home, "plugin-data", "config.json"),
    JSON.stringify(value)
  );
};

const git = async (copy: Copy, ...args: string[]) => {
  await mustExec("git", args, {
    cwd: copy.root,
    env: { ...process.env, ...copy.env },
  });
};

const worktree = (copy: Copy) =>
  path.join(copy.home, "tern-wt", "worktrees", "repo", "x");

const cloneRoot = (copy: Copy) => path.join(copy.home, "src");

const gh = (copy: Copy, body: string) => {
  const bin = path.join(copy.dir, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  copy.env.PATH = `${bin}${path.delimiter}${copy.env.PATH}`;
  config(copy, { cloneRoot: cloneRoot(copy) });
};

const SUCCESS: Success[] = [
  {
    argv: ({ root }) => [
      "create",
      "--repo",
      root,
      "--branch",
      "x",
      "--new",
      "--no-tab",
    ],
    keys: [
      "branch",
      "carried",
      "kind",
      "owner",
      "path",
      "repo",
      "setup",
      "status",
      "tab",
      "warnings",
    ],
    name: "create",
    prepare: (copy) => {
      config(copy, { pool: false });
    },
  },
  {
    argv: (copy) => ["remove", worktree(copy), "--force", "--keep-tab"],
    keys: [
      "branch",
      "branchDeleted",
      "branchKept",
      "closedBlocks",
      "removed",
      "repo",
      "warnings",
    ],
    name: "remove",
    prepare: async (copy) => {
      await git(copy, "worktree", "add", "-q", "-b", "x", worktree(copy));
    },
  },
  {
    argv: () => ["list"],
    keys: ["checkoutRoot", "root", "warnings", "worktrees"],
    name: "list",
  },
  {
    argv: ({ root }) => ["branches", "--repo", root, "--offline"],
    keys: [
      "branches",
      "default",
      "name",
      "prs",
      "prsFailed",
      "repo",
      "warnings",
      "worktrees",
    ],
    name: "branches",
  },
  { argv: ({ root }) => ["resolve", root], keys: ["repos"], name: "resolve" },
  { argv: () => ["issue-ref", "#7"], keys: ["ref"], name: "issue-ref" },
  {
    argv: () => ["repos"],
    keys: ["owners", "repos", "warnings"],
    name: "repos",
    prepare: (copy) => {
      gh(copy, 'case $1 in api) echo me ;; repo) echo "[]" ;; esac');
    },
  },
  {
    argv: () => ["clone", "me/x"],
    keys: ["cloned", "root"],
    name: "clone",
    prepare: async (copy) => {
      const clone = path.join(cloneRoot(copy), "me", "x");
      config(copy, { cloneRoot: cloneRoot(copy) });
      await git(copy, "init", "-q", clone);
      await git(
        copy,
        "-C",
        clone,
        "remote",
        "add",
        "origin",
        "https://github.com/me/x"
      );
    },
  },
  {
    argv: () => ["new-repo", "me/x", "--visibility", "private"],
    keys: ["nameWithOwner", "root"],
    name: "new-repo",
    prepare: (copy) => {
      gh(copy, '[ "$2" = clone ] && mkdir -p "$4"; exit 0');
    },
  },
  {
    argv: () => ["config"],
    keys: [
      "checkout",
      "cloneRoot",
      "hotkeys",
      "issueBranch",
      "pool",
      "rebuildable",
      "setup",
      "teardown",
    ],
    name: "config",
  },
  { argv: () => ["setup"], keys: ["links"], name: "setup" },
  {
    argv: ({ root }) => ["warm", "--repo", root],
    keys: ["reason", "warmed"],
    name: "warm",
    prepare: (copy) => {
      config(copy, { pool: false });
    },
  },
];

const FAILURE: Failure[] = [
  {
    argv: ({ home }) => ["create", "--repo", home, "--branch", "x"],
    code: "not_a_repo",
    name: "create",
  },
  { argv: () => ["remove", "/"], code: "not_managed", name: "remove" },
  {
    argv: ({ home }) => ["list", "--repo", home],
    code: "not_a_repo",
    name: "list",
  },
  { argv: () => ["branches"], code: "bad_args", name: "branches" },
  { argv: () => ["resolve", "--x"], code: "bad_args", name: "resolve" },
  { argv: () => ["issue-ref"], code: "bad_args", name: "issue-ref" },
  { argv: () => ["repos"], code: "gh_failed", name: "repos" },
  { argv: () => ["clone", "me/x"], code: "gh_failed", name: "clone" },
  { argv: () => ["new-repo", "me/x"], code: "bad_args", name: "new-repo" },
  {
    argv: () => ["config"],
    code: "config_invalid",
    name: "config",
    prepare: (copy) => {
      config(copy, { nope: 1 });
    },
  },
  {
    argv: () => ["setup"],
    code: "path_conflict",
    name: "setup",
    prepare: ({ home }) => {
      mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
      writeFileSync(path.join(home, ".local", "bin", "tern-wt"), "");
    },
  },
  { argv: () => ["serve", "--nope"], code: "bad_args", name: "serve" },
  { argv: () => ["warm"], code: "bad_args", name: "warm" },
  { argv: () => ["nope"], code: "bad_args", name: "an unknown command" },
];

const HELP: [string[], string][] = [
  [["-h"], "tern-wt: git worktrees as Tern tabs."],
  [["--help"], "tern-wt: git worktrees as Tern tabs."],
  [["help", "create"], "Make or reuse the worktree of a branch"],
  [["create", "--help"], "Make or reuse the worktree of a branch"],
];

interface RunOutput {
  code: number | null;
  stderr: string;
  stdout: string;
}

const STDIN_ROW: Row = {
  argv: () => ["issue-ref", "--stdin"],
  input: " #7\r\n",
  name: "stdin",
};

const SERVE_ROW: Row = {
  argv: () => ["serve"],
  input: [
    { argv: ["issue-ref", "#7"], id: 1 },
    { argv: ["nope"], id: 2 },
  ]
    .map((request) => `${JSON.stringify(request)}\n`)
    .join(""),
  name: "serve",
};

describe("bin/tern-wt contract", () => {
  const successRuns = new Map<string, RunOutput>();
  const failureRuns = new Map<string, RunOutput>();
  const helpRuns = new Map<string, RunOutput>();
  let stdinRun: RunOutput = { code: null, stderr: "", stdout: "" };
  let serveRun: RunOutput = { code: null, stderr: "", stdout: "" };

  beforeAll(async () => {
    await Promise.all([
      ...SUCCESS.map(async (row) => {
        successRuns.set(row.name, await run(row));
      }),
      ...FAILURE.map(async (row) => {
        failureRuns.set(row.name, await run(row));
      }),
      ...HELP.map(async ([args]) => {
        helpRuns.set(
          args.join(" "),
          await run({ argv: () => args, name: "help" })
        );
      }),
      (async () => {
        stdinRun = await run(STDIN_ROW);
      })(),
      (async () => {
        serveRun = await run(SERVE_ROW);
      })(),
    ]);
  });

  it.each(SUCCESS)(
    "prints one JSON line with the keys of $name and exits 0",
    (row) => {
      const { code, stderr, stdout } = successRuns.get(row.name) ?? {
        code: null,
        stderr: "",
        stdout: "",
      };

      const lines = stdout.split("\n");
      // SAFETY: the check below fails unless the first line is the JSON object of the command.
      const json = JSON.parse(lines[0]) as Record<string, Json>;

      expect({
        code,
        stderr,
        keys: Object.keys(json).toSorted(),
        lines: lines.length,
      }).toStrictEqual({
        code: 0,
        keys: row.keys,
        lines: 2,
        stderr: "",
      });
    }
  );

  it.each(FAILURE)(
    "prints the $code envelope of $name on standard output, its message on standard error, and exits 1",
    (row) => {
      const { code, stderr, stdout } = failureRuns.get(row.name) ?? {
        code: null,
        stderr: "",
        stdout: "",
      };

      // SAFETY: the check below fails unless standard output is the error envelope.
      const json = JSON.parse(stdout) as {
        error: { code: string; message: string };
      };

      expect({ code, stderr, stdout, error: json.error.code }).toStrictEqual({
        code: 1,
        error: row.code,
        stderr: `${json.error.message}\n`,
        stdout: `${JSON.stringify(json)}\n`,
      });
    }
  );

  it.each(HELP)("prints the help text of %j and exits 0", (args, start) => {
    const { code, stderr, stdout } = helpRuns.get(args.join(" ")) ?? {
      code: null,
      stderr: "",
      stdout: "",
    };

    expect({ code, stderr, start: stdout.startsWith(start) }).toStrictEqual({
      code: 0,
      start: true,
      stderr: "",
    });
  });

  it("reads the reference of issue-ref --stdin from standard input", () => {
    expect(stdinRun).toStrictEqual({
      code: 0,
      stderr: "",
      stdout: `${JSON.stringify({ ref: { kind: "issue", number: "7", repo: null } })}\n`,
    });
  });

  it("answers two serve requests with one line each, and exits 0 at the end of standard input", () => {
    const { code, stderr, stdout } = serveRun;

    // SAFETY: the check below fails unless each line is one answer of serve.
    const answers = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; code: number })
      .toSorted((a, b) => a.id - b.id);

    expect({ answers, code, stderr }).toStrictEqual({
      answers: [
        {
          code: 0,
          id: 1,
          stderr: "",
          stdout: `${JSON.stringify({ ref: { kind: "issue", number: "7", repo: null } })}\n`,
        },
        {
          code: 1,
          id: 2,
          stderr: "unknown command nope\n",
          stdout: `${JSON.stringify({ error: { code: "bad_args", message: "unknown command nope" } })}\n`,
        },
      ],
      code: 0,
      stderr: "",
    });
  });
});
