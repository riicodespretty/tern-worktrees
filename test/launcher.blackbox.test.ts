import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  gitShim,
  spawnCli,
  tempDir,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const envelope = (code: string, message: string): string =>
  `${JSON.stringify({ error: { code, message } })}\n`;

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

describe("bin/tern-wt launcher", () => {
  beforeEach(() => {
    useSandbox();
  });

  it("runs the bin/tern-wt shim end to end", () => {
    expect([spawnCli(["resolve", "/tmp"]), spawnCli(["nope"])]).toStrictEqual([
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
    ]);
  });

  it("keeps the PATH of the caller ahead of the fallback dirs of the shim", async () => {
    const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf-8",
    });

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
