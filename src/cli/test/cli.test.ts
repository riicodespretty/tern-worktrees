import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { COMMAND_USAGE } from "@/cli/usage.ts";
import { TEARDOWNS } from "@/config/config.ts";
import { CliError } from "@/core/proc/proc.ts";

interface Thrown {
  value: unknown;
}

const thrown = vi.hoisted(() => {
  const state: Thrown = { value: null };

  return state;
});

vi.mock(import("@/commands/repos/repos.ts"), async (importOriginal) => {
  const actual = await importOriginal();

  return {
    run: async (args: string[]) => {
      if (thrown.value !== null) {
        // oxlint-disable-next-line typescript/only-throw-error -- a command can throw a value that is not an Error.
        throw thrown.value;
      }

      return await actual.run(args);
    },
  };
});

const PACKAGE = path.resolve(import.meta.dirname, "..", "..", "..");
const read = (file: string) => readFileSync(path.join(PACKAGE, file), "utf-8");
const COMMANDS = readdirSync(path.join(PACKAGE, "src", "commands"));
const SYNOPSIS = /^`(?<usage>tern-wt (?<name>[a-z][a-z-]*)(?: [^`]*)?)`/gmu;
const OVERVIEW_ROW = /^ {2}(?<name>[a-z-]+) {2,}(?<summary>\S.*)$/gmu;

const CREATE_HELP =
  "Make or reuse the worktree of a branch, an issue or a pull request, and open its tab.\n\n  tern-wt create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]\n  tern-wt create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]\n";

const failed = (code: string, message: string, extra = {}) => {
  const json = { error: { code, message, ...extra } };

  return {
    code: 1,
    stderr: `${message}\n`,
    stdout: `${JSON.stringify(json)}\n`,
    json,
  };
};

const POLICY_KEY = /^\t(?:\["(?<key>[^"]*)"\]|(?<bare>\w+)) =/gmu;
const LIST_ITEM = /"(?<key>[^"]*)"/gu;

const luauKeys = (file: string, table: string, key: RegExp) => {
  const body =
    new RegExp(`^local ${table} = \\{(?<body>[^}]*)\\}$`, "mu").exec(read(file))
      ?.groups?.body ?? "";

  return [...body.matchAll(key)].map(
    ({ groups }) => groups?.key ?? groups?.bare
  );
};

describe("cli", () => {
  const repo = useRepo("plain");

  it.each([[[]], [["help"]], [["--help"]], [["-h"]], [["--help", "create"]]])(
    "prints the overview for %j, also with a bad options file",
    async (argv) => {
      repo.config({ teardown: "all" });

      const { code, stderr, stdout } = await repo.cli(...argv);
      const rows = [...stdout.matchAll(OVERVIEW_ROW)];

      expect([code, stderr]).toStrictEqual([0, ""]);
      expect(stdout).toMatch(
        /^tern-wt: git worktrees as Tern tabs\. Each command below prints one JSON object\.\n\nCommands:\n(?: {2}.*\n)+\nRun tern-wt <command> --help for the arguments of a command\.\n$/u
      );
      expect(new Set(rows.map(({ groups }) => groups?.name))).toStrictEqual(
        new Set(COMMANDS)
      );
      expect(
        new Set(
          rows.map(
            ({ 0: row, groups }) => row.length - String(groups?.summary).length
          )
        ).size
      ).toBe(1);
    }
  );

  it.each([
    [["create", "--help"]],
    [["create", "--repo", ".", "-h"]],
    [["help", "create"]],
  ])("prints the usage of one command for %j", async (argv) => {
    await expect(repo.cli(...argv)).resolves.toMatchObject({
      code: 0,
      stderr: "",
      stdout: CREATE_HELP,
    });
  });

  it("keeps each usage line and the command order equal to the synopses of SKILL.md", () => {
    const synopses = new Map<string, string[]>();

    for (const { groups } of read("skills/tern-worktrees/SKILL.md").matchAll(
      SYNOPSIS
    )) {
      const name = String(groups?.name);
      synopses.set(name, [
        ...(synopses.get(name) ?? []),
        String(groups?.usage),
      ]);
    }

    expect([...synopses]).toStrictEqual(
      Object.entries(COMMAND_USAGE).map(([name, { usage }]) => [
        name,
        [...usage],
      ])
    );
  });

  it.each([
    [["help", "nope"], "nope"],
    [["help", "toString"], "toString"],
    [["nope", "--help"], "nope"],
    [["nope"], "nope"],
    [["Resolve"], "Resolve"],
    [["resolve/../resolve"], "resolve/../resolve"],
    [["new_repo"], "new_repo"],
  ])("rejects the unknown command %j", async (argv, name) => {
    await expect(repo.cli(...argv)).resolves.toStrictEqual(
      failed("bad_args", `unknown command ${name}`)
    );
  });

  it.each(COMMANDS)(
    "loads %s and turns an unknown option into bad_args",
    async (name) => {
      const { code, json } = await repo.cli(name, "--nope");

      expect([code, json]).toMatchObject([1, { error: { code: "bad_args" } }]);
      expect(JSON.stringify(json)).toContain("'--nope'");
    }
  );

  it("gives a --help after -- to the command", async () => {
    await expect(repo.cli("issue-ref", "--", "--help")).resolves.toMatchObject({
      code: 0,
      json: { ref: null },
    });
  });

  it("fails each command with config_invalid on a bad options file", async () => {
    repo.config({ teardown: "all" });
    const file = path.join(repo.home, "plugin-data", "config.json");
    const message = `${file}: teardown: expected one of ${TEARDOWNS.join(", ")}`;

    await expect(repo.cli("config")).resolves.toStrictEqual(
      failed("config_invalid", message)
    );
    await expect(repo.cli("nope")).resolves.toMatchObject({
      code: 1,
      stderr: `${message}\n`,
    });
  });

  it.each([
    [
      new CliError("path_conflict", "taken", { path: "/x" }),
      "path_conflict",
      "taken",
      { path: "/x" },
    ],
    [new Error("boom"), "git_failed", "boom", {}],
    [new TypeError("odd"), "git_failed", "odd", {}],
    [
      Object.assign(new Error("gone"), { code: "ENOENT" }),
      "git_failed",
      "gone",
      {},
    ],
    [
      Object.assign(new Error("bad"), { code: "ERR_PARSE_ARGS_X" }),
      "bad_args",
      "bad",
      {},
    ],
    ["plain", "git_failed", "plain", {}],
  ])(
    "puts the throw %s of a command into the envelope",
    async (cause, code, message, extra) => {
      thrown.value = cause;

      const result = await repo.cli("repos");
      thrown.value = null;

      expect(result).toStrictEqual(failed(code, message, extra));
    }
  );

  it("accepts the argv of each plugin call", async () => {
    const vars = new Map([
      ["branch", "x"],
      ["dir", repo.root],
      ["issue", "https://github.com/me/app/issues/42"],
      ["nameWithOwner", "me/app"],
      ["pr", "7"],
      ["repo", repo.root],
      ["visibility", "private"],
      ["worktree", path.join(repo.home, "tern-wt", "worktrees", "repo", "x")],
    ]);

    const filled = read("test/fixtures/contract/argv.json").replaceAll(
      /\{\{(?<key>\w+)\}\}/gu,
      (_all, key: string) => vars.get(key) ?? ""
    );

    // SAFETY: the fixture maps each plugin call to its arguments, a list of strings.
    const calls = JSON.parse(filled) as Record<string, string[]>;

    const runs = await Promise.all(
      Object.values(calls).map(async (argv) => await repo.cli(...argv))
    );

    expect(
      runs
        .map(({ stderr }) => stderr)
        .filter((text) => /option|argument/iu.test(text))
    ).toStrictEqual([]);
  });

  it("prints the options file with each default filled in", async () => {
    repo.config({ teardown: "worktree" });
    await expect(repo.cli("config")).resolves.toMatchObject({
      code: 0,
      stdout: `${JSON.stringify({
        checkout: "auto",
        cloneRoot: path.join(repo.home, "Developer"),
        hotkeys: { new: ["cmd+shift+w"] },
        issueBranch: { fixLabels: ["bug", "fix", "regression", "hotfix"] },
        pool: true,
        rebuildable: {},
        setup: {},
        teardown: "worktree",
      })}\n`,
    });
  });

  it("keeps the defaults and teardown values of lib/ equal to the options file", async () => {
    const { json } = await repo.cli("config");
    expect(json).toMatchObject({
      hotkeys: { new: luauKeys("lib/hotkeys.luau", "DEFAULT_KEYS", LIST_ITEM) },
    });
    expect(
      new Set(luauKeys("lib/teardown.luau", "POLICY", POLICY_KEY))
    ).toStrictEqual(new Set(TEARDOWNS));
    expect(
      new Set(luauKeys("lib/teardown.luau", "CHECKOUT_POLICY", POLICY_KEY))
    ).toStrictEqual(new Set(TEARDOWNS));
  });

  it.each([
    [
      ["https://github.com/Acme/App/issues/3"],
      "",
      { kind: "issue", number: "3", repo: "acme/app" },
    ],
    [
      ["https://github.com/acme/app/pull/9"],
      "",
      { kind: "pr", number: "9", repo: "acme/app" },
    ],
    [["#7"], "", { kind: "issue", number: "7", repo: null }],
    [["--", "-bad"], "", null],
    [["text"], "", null],
    [
      ["--stdin"],
      " https://github.com/acme/app/issues/3\n",
      { kind: "issue", number: "3", repo: "acme/app" },
    ],
    [["--stdin"], "#7", { kind: "issue", number: "7", repo: null }],
    [["#7"], "#8", { kind: "issue", number: "7", repo: null }],
  ])(
    "reads the issue reference of %j with input %j",
    async (argv, input, ref) => {
      await expect(
        repo.cliWith(input, "issue-ref", ...argv)
      ).resolves.toMatchObject({
        code: 0,
        json: { ref },
      });
    }
  );

  it.each([[[]], [["one", "two"]], [["--stdin", "one"]]])(
    "rejects the issue-ref arguments %j",
    async (argv) => {
      await expect(repo.cli("issue-ref", ...argv)).resolves.toStrictEqual(
        failed("bad_args", "issue-ref needs one issue reference")
      );
    }
  );
});
