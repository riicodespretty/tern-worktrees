import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  failed,
  runCli,
  useCliSandbox,
  writeOptions,
} from "@test/blackbox.test-utils.ts";
import type { Sandbox } from "@test/sandbox.test-utils.ts";
import { REPO_DIR, spawnCli, tempDir } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const COMMANDS: [string, string, number][] = [
  [
    "create",
    "Make or reuse the worktree of a branch, an issue or a pull request, and open its tab.",
    2,
  ],
  ["remove", "Tear down a managed worktree and close its tabs.", 1],
  ["list", "List the managed worktrees, and the omp-owned ones with --all.", 1],
  [
    "branches",
    "List the branches, open pull requests and worktrees of a repository.",
    1,
  ],
  [
    "resolve",
    "Give the repository root, name, owner and GitHub origin of each directory.",
    1,
  ],
  ["issue-ref", "Parse one issue or pull request reference.", 2],
  ["repos", "List the GitHub repositories of your user and organizations.", 1],
  ["clone", "Clone a GitHub repository to the clone root.", 1],
  ["new-repo", "Make a GitHub repository, then clone it.", 1],
  ["config", "Print the options file with each default filled in.", 1],
  ["setup", "Link tern-wt and the skill to this package.", 1],
  [
    "serve",
    "Run each JSON request line of standard input and answer it with one JSON line.",
    1,
  ],
];

const OVERVIEW = [
  "tern-wt: git worktrees as Tern tabs. Each command below prints one JSON object.",
  "",
  "Commands:",
  "  create     Make or reuse the worktree of a branch, an issue or a pull request, and open its tab.",
  "  remove     Tear down a managed worktree and close its tabs.",
  "  list       List the managed worktrees, and the omp-owned ones with --all.",
  "  branches   List the branches, open pull requests and worktrees of a repository.",
  "  resolve    Give the repository root, name, owner and GitHub origin of each directory.",
  "  issue-ref  Parse one issue or pull request reference.",
  "  repos      List the GitHub repositories of your user and organizations.",
  "  clone      Clone a GitHub repository to the clone root.",
  "  new-repo   Make a GitHub repository, then clone it.",
  "  config     Print the options file with each default filled in.",
  "  setup      Link tern-wt and the skill to this package.",
  "  serve      Run each JSON request line of standard input and answer it with one JSON line.",
  "  warm       Make the pool worktree that the next create of a linked worktree takes.",
  "",
  "Run tern-wt <command> --help for the arguments of a command.",
  "",
].join("\n");

const SKILL_MD = readFileSync(
  path.join(REPO_DIR, "skills", "tern-worktrees", "SKILL.md"),
  "utf-8"
);

const USAGE_LINE = /^`(?<usage>tern-wt [^`]+)`$/u;

const skillUsage = (name: string) => {
  const start = SKILL_MD.indexOf(`### \`${name}\`\n`);
  const end = SKILL_MD.indexOf("\n#", start + 1);

  return SKILL_MD.slice(start, end)
    .split("\n")
    .flatMap((line) => USAGE_LINE.exec(line)?.groups?.usage ?? []);
};

const STRAY_POSITIONAL =
  "Unexpected argument 'stray'. This command does not take positional arguments";

let sandbox: Sandbox;

describe("tern-wt help", () => {
  beforeEach(() => {
    ({ sandbox } = useCliSandbox());
  });

  it.each([[[]], [["help"]], [["-h"]], [["--help"]], [["--help", "nope"]]])(
    "prints the overview for %j with exit 0 and empty standard error, also with a bad options file",
    async (args) => {
      writeOptions(sandbox, "{");
      await expect(spawnCli(args)).resolves.toStrictEqual({
        status: 0,
        stderr: "",
        stdout: OVERVIEW,
      });
    }
  );

  it.each(COMMANDS.map(([name, summary, count]) => ({ count, name, summary })))(
    "prints the summary and the usage lines of SKILL.md for help $name and $name --help",
    async ({ count, name, summary }) => {
      const usage = skillUsage(name);
      const lines = usage.map((line) => `  ${line}\n`).join("");

      const help = {
        status: 0,
        stderr: "",
        stdout: `${summary}\n\n${lines}`,
      };

      expect(usage).toHaveLength(count);
      expect([
        await spawnCli(["help", name]),
        await spawnCli([name, "--help"]),
      ]).toStrictEqual([help, help]);
    }
  );

  it.each([[["help", "nope"]], [["nope", "--help"]]])(
    "fails with bad_args unknown command nope for %j",
    async (args) => {
      await expect(runCli(args)).resolves.toStrictEqual(
        failed("bad_args", "unknown command nope")
      );
    }
  );

  it("gives a help flag after -- to the command", async () => {
    await expect(
      spawnCli(["issue-ref", "--", "--help"])
    ).resolves.toStrictEqual({
      status: 0,
      stderr: "",
      stdout: `${JSON.stringify({ ref: null })}\n`,
    });
  });

  it.skipIf(existsSync("/opt/homebrew/bin/bun"))(
    "prints bun not found and exits 1 when the launcher finds no Bun",
    async () => {
      vi.stubEnv("PATH", "/usr/bin:/bin");
      vi.stubEnv("HOME", tempDir("no-bun-home"));
      await expect(spawnCli(["config"])).resolves.toStrictEqual({
        status: 1,
        stderr: "bun not found\n",
        stdout: `${JSON.stringify({ error: { code: "bad_args", message: "bun not found" } })}\n`,
      });
    }
  );
});

describe("tern-wt output of each command", () => {
  beforeEach(() => {
    useCliSandbox();
  });

  it("fails with exit 1, the envelope on standard output and the message on standard error for an unknown command", async () => {
    await expect(spawnCli(["nope"])).resolves.toStrictEqual({
      status: 1,
      stderr: "unknown command nope\n",
      stdout: `${JSON.stringify({ error: { code: "bad_args", message: "unknown command nope" } })}\n`,
    });
  });

  it.each(COMMANDS.map(([name]) => name))(
    "fails with bad_args that quotes the unknown flag for %s",
    async (name) => {
      const { json, stderr, status } = await runCli([name, "--nope"]);
      expect({ json, status }).toStrictEqual({
        json: { error: { code: "bad_args", message: stderr.trimEnd() } },
        status: 1,
      });
      expect(stderr).toMatch(/^Unknown option '--nope'/u);
    }
  );

  it.each(["create", "list", "branches", "repos", "config", "setup"])(
    "fails with bad_args that quotes a stray positional for %s",
    async (name) => {
      await expect(runCli([name, "stray"])).resolves.toStrictEqual(
        failed("bad_args", STRAY_POSITIONAL)
      );
    }
  );
});
