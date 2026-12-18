import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { CommandLoader, CommandModule } from "../src/cli.ts";
import { commandLoader, main } from "../src/cli.ts";
import { CliError, must } from "../src/proc.ts";
import type { Sandbox } from "./helpers.ts";
import {
  contract,
  gitShim,
  managedPath,
  REPO_DIR,
  spawnCli,
  tempDir,
  tmpRepo,
  useSandbox,
} from "./helpers.ts";

vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();

  return {
    ...fs,
    readFileSync:
      // SAFETY: the wrapper gives each call the return value of the real `readFileSync` for the same arguments, and '' for standard input.
      ((
        file: Parameters<typeof fs.readFileSync>[0],
        options?: Parameters<typeof fs.readFileSync>[1]
      ) =>
        file === 0
          ? ""
          : fs.readFileSync(file, options)) as typeof fs.readFileSync,
  };
});

interface Envelope {
  error: { code: string; message: string };
}

const envelope = (code: string, message: string): string =>
  `${JSON.stringify({ error: { code, message } })}\n`;

const parseEnvelope = (stdout: string): Envelope =>
  // SAFETY: main prints the error envelope as one JSON line.
  JSON.parse(stdout) as Envelope;

const fixtures = commandLoader(
  async (name) =>
    // SAFETY: each module in `fixtures/commands/` exports `run(args)`.
    (await import(`./fixtures/commands/${name}.ts`)) as CommandModule
);

const COMMANDS = readdirSync(path.join(REPO_DIR, "src", "commands")).map(
  (file) => path.basename(file, ".ts")
);

const OVERVIEW_ROW = /^ {2}(?<name>[a-z-]+) {2,}(?<summary>\S.*)$/gmu;

const fakeBun = (home: string, folder: string, marker: string): string => {
  const dir = path.join(home, folder);
  mkdirSync(dir, { recursive: true });
  const bun = path.join(dir, "bun");
  writeFileSync(
    bun,
    `#!/bin/sh\nprintf '%s\\n%s\\n' "$0" "$PATH" > '${marker}'\n`,
    { mode: 0o755 }
  );

  return bun;
};

/**
 * Runs `bin/tern-wt resolve /tmp` with `HOME` set to `home` and no Bun on `PATH`, and returns the Bun it ran and the `PATH` it gave that Bun.
 *
 * @param home - The folder that the launcher gets as `HOME`.
 * @param marker - The file where the fake Bun writes its path and its `PATH`.
 * @returns The exit status of the launcher, the path of the Bun that it ran and the `PATH` that it gave that Bun.
 */
const runLauncher = (home: string, marker: string) => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", "/usr/bin:/bin");
  const { status } = spawnCli(["resolve", "/tmp"]);
  const [ran = "", pathLine = ""] = readFileSync(marker, "utf-8").split("\n");

  return { path: pathLine, ran, status };
};

/**
 * The `PATH` that `bin/tern-wt` gives Bun when the caller's `PATH` is `/usr/bin:/bin` and `HOME` is `home`.
 *
 * @param home - The folder that the launcher gets as `HOME`.
 * @returns The `PATH` that `bin/tern-wt` gives Bun, with the fallback folders in order.
 */
const launcherPath = (home: string): string =>
  [
    "/usr/bin",
    "/bin",
    `${home}/.vite-plus/bin`,
    "/opt/homebrew/bin",
    "/usr/local/bin",
    `${home}/.bun/bin`,
    `${home}/.local/bin`,
    `${home}/Library/Application Support/Tern/ovnfs/bin`,
    `${home}/.local/share/mise/shims`,
  ].join(":");

let sandbox: Sandbox;

describe("cli", () => {
  beforeEach(() => {
    sandbox = useSandbox();
  });

  describe(commandLoader, () => {
    it.each([
      "Resolve",
      "../cli",
      "resolve.ts",
      "nope1",
      "1nope",
      "new_repo",
      "",
    ])("never imports the name %j", async (name) => {
      const imported: string[] = [];

      const load = commandLoader(async (moduleName) => {
        imported.push(moduleName);

        return await fixtures("throw-error");
      });

      await expect(load(name)).rejects.toThrow(
        new CliError("bad_args", `unknown command ${name}`)
      );
      expect(imported).toStrictEqual([]);
    });
  });

  describe(main, () => {
    it("prints the result of a command as one JSON line", async () => {
      const repo = await tmpRepo("demo");
      await expect(main(["resolve", repo.dir])).resolves.toStrictEqual({
        code: 0,
        stderr: "",
        stdout: `${JSON.stringify({ repos: [{ dir: repo.dir, name: "demo", origin: null, owner: null, root: repo.dir }] })}\n`,
      });
    });

    it("rejects an unknown command name as bad_args", async () => {
      await expect(main(["nope"])).resolves.toStrictEqual({
        code: 1,
        stderr: "unknown command nope\n",
        stdout: envelope("bad_args", "unknown command nope"),
      });
    });

    it.each(COMMANDS)(
      "loads %s and turns an unknown option into bad_args",
      async (name) => {
        const result = await main([name, "--nope"]);
        const { error } = parseEnvelope(result.stdout);
        expect([result.code, error.code]).toStrictEqual([1, "bad_args"]);
        expect(error.message).toContain("'--nope'");
      }
    );

    it("accepts the argv of each plugin call in the argv contract", async () => {
      vi.stubEnv("HOME", tempDir("home"));

      const vars = {
        branch: "x",
        dir: sandbox.tmp,
        issue: "https://github.com/me/app/issues/42",
        nameWithOwner: "me/app",
        pr: "7",
        repo: sandbox.tmp,
        text: "-bad",
        visibility: "private",
        worktree: managedPath("x", "app"),
      };

      // SAFETY: `argv.json` maps the name of each plugin call to its arguments, a list of strings.
      const calls = Object.entries(
        contract("argv", vars) as Record<string, string[]>
      );

      const rejected = await Promise.all(
        calls.map(async ([name, argv]) => {
          const { stdout } = await main(argv);
          // SAFETY: main prints one JSON line, and on a failure that line is the error envelope.
          const { error } = JSON.parse(stdout) as Partial<Envelope>;

          return error?.code === "bad_args"
            ? `${name}: ${error.message}`
            : null;
        })
      );

      expect(rejected.filter((line) => line !== null)).toStrictEqual([]);
    });

    it("fails every command with config_invalid on an invalid options file", async () => {
      writeFileSync(
        path.join(sandbox.pluginData, "config.json"),
        JSON.stringify({ teardown: "all" })
      );

      const results = await Promise.all([
        main(["resolve", "/tmp"]),
        main(["nope"]),
      ]);

      expect(
        results.map((result) => [
          result.code,
          parseEnvelope(result.stdout).error.code,
        ])
      ).toStrictEqual([
        [1, "config_invalid"],
        [1, "config_invalid"],
      ]);
      expect(parseEnvelope(results[0]?.stdout ?? "").error.message).toContain(
        "teardown: expected one of"
      );
    });

    it("reports a command module that fails to load as unknown", async () => {
      await expect(main(["broken"], fixtures)).resolves.toStrictEqual({
        code: 1,
        stderr: "unknown command broken\n",
        stdout: envelope("bad_args", "unknown command broken"),
      });
    });

    it("puts the extra fields of a CliError into the envelope", async () => {
      await expect(main(["throw-cli-error"], fixtures)).resolves.toStrictEqual({
        code: 1,
        stderr: "taken\n",
        stdout: `${JSON.stringify({ error: { code: "path_conflict", message: "taken", path: "/x" } })}\n`,
      });
    });

    it("reports any other error as git_failed", async () => {
      await expect(main(["throw-error"], fixtures)).resolves.toStrictEqual({
        code: 1,
        stderr: "boom\n",
        stdout: envelope("git_failed", "boom"),
      });
    });

    it("reports a thrown non-error as git_failed", async () => {
      await expect(main(["throw-non-error"], fixtures)).resolves.toStrictEqual({
        code: 1,
        stderr: "plain\n",
        stdout: envelope("git_failed", "plain"),
      });
    });

    it("keeps a TypeError that is not from parseArgs as git_failed", async () => {
      await expect(main(["throw-type-error"], fixtures)).resolves.toStrictEqual(
        { code: 1, stderr: "odd\n", stdout: envelope("git_failed", "odd") }
      );
    });

    it("runs the bin/tern-wt shim end to end", () => {
      expect([spawnCli(["resolve", "/tmp"]), spawnCli(["nope"])]).toStrictEqual(
        [
          {
            status: 0,
            stderr: "",
            stdout: `${JSON.stringify({ repos: [{ dir: "/tmp", name: null, origin: null, owner: null, root: null }] })}\n`,
          },
          {
            status: 1,
            stderr: "unknown command nope\n",
            stdout: envelope("bad_args", "unknown command nope"),
          },
        ]
      );
    });

    it("keeps the PATH of the caller ahead of the fallback dirs of the shim", async () => {
      const gitPath = await must(["sh", "-c", "command -v git"], "git_failed");
      const realGit = gitPath.trim();
      const home = tempDir("home");
      const fallbackBin = path.join(home, ".local", "bin");
      mkdirSync(fallbackBin, { recursive: true });
      writeFileSync(
        path.join(fallbackBin, "git"),
        `#!/bin/sh\nexec '${realGit}' "$@"\n`,
        { mode: 0o755 }
      );
      const marker = path.join(tempDir("marker"), "ran");
      vi.stubEnv("HOME", home);
      await gitShim(`: > '${marker}'`);
      expect(spawnCli(["resolve", "/tmp"]).status).toBe(0);
      expect(existsSync(marker)).toBeTruthy();
    });

    describe("without Bun on the PATH of the caller", () => {
      it("prefers ~/.vite-plus/bin/bun to the other fallbacks, and gives Bun the fallback folders in order", () => {
        const home = tempDir("home");
        const marker = path.join(tempDir("marker"), "ran");
        const bun = fakeBun(home, ".vite-plus/bin", marker);
        fakeBun(home, ".bun/bin", marker);
        fakeBun(home, ".local/share/mise/shims", marker);
        expect(runLauncher(home, marker)).toStrictEqual({
          path: launcherPath(home),
          ran: bun,
          status: 0,
        });
      });

      it.skipIf(existsSync("/opt/homebrew/bin/bun"))(
        "prefers ~/.bun/bin/bun to a mise shim",
        () => {
          const home = tempDir("home");
          const marker = path.join(tempDir("marker"), "ran");
          const bun = fakeBun(home, ".bun/bin", marker);
          fakeBun(home, ".local/share/mise/shims", marker);
          expect(runLauncher(home, marker)).toStrictEqual({
            path: launcherPath(home),
            ran: bun,
            status: 0,
          });
        }
      );

      it.skipIf(existsSync("/opt/homebrew/bin/bun"))(
        "uses the mise shim when it is the only Bun, and puts the shims last on PATH",
        () => {
          const home = tempDir("home");
          const marker = path.join(tempDir("marker"), "ran");
          const shim = fakeBun(home, ".local/share/mise/shims", marker);
          expect(runLauncher(home, marker)).toStrictEqual({
            path: launcherPath(home),
            ran: shim,
            status: 0,
          });
        }
      );
    });
  });

  describe("help", () => {
    const CREATE_HELP =
      "Make or reuse the worktree of a branch, an issue or a pull request, and open its tab.\n\n  tern-wt create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]\n  tern-wt create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]\n";

    it.each([[[]], [["help"]], [["--help"]], [["-h"]], [["--help", "create"]]])(
      "prints the overview for %j, also with an invalid options file",
      async (argv) => {
        writeFileSync(path.join(sandbox.pluginData, "config.json"), "{");
        const { code, stderr, stdout } = await main(argv);
        expect([code, stderr]).toStrictEqual([0, ""]);
        expect(
          stdout.startsWith(
            "tern-wt: git worktrees as Tern tabs. Each command below prints one JSON object.\n\nCommands:\n"
          )
        ).toBeTruthy();
        expect(
          stdout.endsWith(
            "\nRun tern-wt <command> --help for the arguments of a command.\n"
          )
        ).toBeTruthy();

        const rows = [...stdout.matchAll(OVERVIEW_ROW)].map(
          ({ 0: row, groups }) => ({
            column: row.length - String(groups?.summary).length,
            name: String(groups?.name),
          })
        );

        expect(rows.map(({ name }) => name).toSorted()).toStrictEqual(
          COMMANDS.toSorted()
        );
        expect(new Set(rows.map(({ column }) => column)).size).toBe(1);
      }
    );

    it.each([
      [["create", "--help"]],
      [["create", "--repo", ".", "-h"]],
      [["help", "create"]],
    ])("prints the usage of one command for %j", async (argv) => {
      await expect(main(argv)).resolves.toStrictEqual({
        code: 0,
        stderr: "",
        stdout: CREATE_HELP,
      });
    });

    it.each([
      [["help", "nope"], "nope"],
      [["help", "toString"], "toString"],
      [["nope", "--help"], "nope"],
    ])("rejects help for an unknown command %j", async (argv, topic) => {
      await expect(main(argv)).resolves.toStrictEqual({
        code: 1,
        stderr: `unknown command ${topic}\n`,
        stdout: envelope("bad_args", `unknown command ${topic}`),
      });
    });

    it("passes a --help after -- to the command", async () => {
      const echo = vi
        .fn<CommandLoader>()
        .mockResolvedValue({ run: (args: string[]) => ({ args }) });

      await expect(
        main(["resolve", "--", "--help"], echo)
      ).resolves.toStrictEqual({
        code: 0,
        stderr: "",
        stdout: '{"args":["--","--help"]}\n',
      });
    });
  });
});
