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

const envelope = (code: string, message: string) =>
  `${JSON.stringify({ error: { code, message } })}\n`;

const fakeBun = (home: string, folder: string, marker: string) => {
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

const runLauncher = async (home: string, marker: string) => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("PATH", "/usr/bin:/bin");
  const { status } = await spawnCli(["resolve", "/tmp"]);
  const [ran = "", pathLine = ""] = readFileSync(marker, "utf-8").split("\n");

  return { path: pathLine, ran, status };
};

const launcherPath = (home: string) =>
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

  it("runs the bin/tern-wt shim end to end", async () => {
    expect([
      await spawnCli(["resolve", "/tmp"]),
      await spawnCli(["nope"]),
    ]).toStrictEqual([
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
    const { status } = await spawnCli(["resolve", "/tmp"]);
    expect(status).toBe(0);
    expect(existsSync(marker)).toBeTruthy();
  });

  describe("without Bun on the PATH of the caller", () => {
    it("prefers ~/.vite-plus/bin/bun to the other fallbacks, and gives Bun the fallback folders in order", async () => {
      const home = tempDir("home");
      const marker = path.join(tempDir("marker"), "ran");
      const bun = fakeBun(home, ".vite-plus/bin", marker);
      fakeBun(home, ".bun/bin", marker);
      fakeBun(home, ".local/share/mise/shims", marker);
      await expect(runLauncher(home, marker)).resolves.toStrictEqual({
        path: launcherPath(home),
        ran: bun,
        status: 0,
      });
    });

    it.skipIf(existsSync("/opt/homebrew/bin/bun"))(
      "prefers ~/.bun/bin/bun to a mise shim",
      async () => {
        const home = tempDir("home");
        const marker = path.join(tempDir("marker"), "ran");
        const bun = fakeBun(home, ".bun/bin", marker);
        fakeBun(home, ".local/share/mise/shims", marker);
        await expect(runLauncher(home, marker)).resolves.toStrictEqual({
          path: launcherPath(home),
          ran: bun,
          status: 0,
        });
      }
    );

    it.skipIf(existsSync("/opt/homebrew/bin/bun"))(
      "uses the mise shim when it is the only Bun, and puts the shims last on PATH",
      async () => {
        const home = tempDir("home");
        const marker = path.join(tempDir("marker"), "ran");
        const shim = fakeBun(home, ".local/share/mise/shims", marker);
        await expect(runLauncher(home, marker)).resolves.toStrictEqual({
          path: launcherPath(home),
          ran: shim,
          status: 0,
        });
      }
    );
  });
});
