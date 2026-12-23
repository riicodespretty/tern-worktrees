import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { afterEach, describe, expect, it } from "vite-plus/test";

const BIN = path.resolve(import.meta.dirname, "..", "bin", "tern-wt");
const HOMEBREW_BUN = existsSync("/opt/homebrew/bin/bun");

const RESOLVED = `${JSON.stringify({ repos: [{ dir: "/tmp", name: null, origin: null, owner: null, root: null }] })}\n`;

let home = "";

const newHome = () => {
  home = mkdtempSync(path.join(realpathSync(tmpdir()), "tern-wt-launcher-"));

  return home;
};

const launch = async (bin: string, env: Record<string, string>, cwd = "/") => {
  const child = spawn(bin, ["resolve", "/tmp"], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      TERN_WT_OMP: path.join(home, "no-omp"),
      TERN_WT_OVNFS: path.join(home, "no-ovnfs"),
      ...env,
    },
  });

  child.stdin.end();

  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);

  return { status: child.exitCode, stderr, stdout };
};

const script = (dir: string, name: string, body: string) => {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });

  return file;
};

const fakeBun = (folder: string, marker: string) =>
  script(
    path.join(home, folder),
    "bun",
    `printf '%s\\n%s\\n' "$0" "$PATH" > '${marker}'`
  );

const withoutBun = async (marker: string) => {
  const { status } = await launch(BIN, { PATH: "/usr/bin:/bin" });
  const [ran = "", pathLine = ""] = readFileSync(marker, "utf-8").split("\n");

  return { path: pathLine, ran, status };
};

const fallbackPath = () =>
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
  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it.each(["the file", "a link", "a link to a link"] as const)(
    "runs from a different folder through %s",
    async (kind) => {
      const dir = newHome();
      const link = path.join(dir, "tern-wt");
      const linkToLink = path.join(dir, "bin", "tern-wt");
      symlinkSync(BIN, link);
      mkdirSync(path.dirname(linkToLink));
      symlinkSync(link, linkToLink);

      const bins = {
        "a link": link,
        "a link to a link": linkToLink,
        "the file": BIN,
      };

      await expect(launch(bins[kind], {}, dir)).resolves.toStrictEqual({
        status: 0,
        stderr: "",
        stdout: RESOLVED,
      });
    }
  );

  it("keeps the PATH of the caller ahead of the fallback dirs of the shim", async () => {
    newHome();

    const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf-8",
    }).trim();

    const mark = (name: string) =>
      `: > '${path.join(home, name)}'; exec '${realGit}' "$@"`;

    script(path.join(home, ".local", "bin"), "git", mark("fallback-ran"));
    const caller = path.join(home, "caller");
    script(caller, "git", mark("caller-ran"));

    const { status } = await launch(BIN, {
      PATH: `${caller}:${process.env.PATH}`,
    });

    expect({
      caller: existsSync(path.join(home, "caller-ran")),
      fallback: existsSync(path.join(home, "fallback-ran")),
      status,
    }).toStrictEqual({ caller: true, fallback: false, status: 0 });
  });

  describe("without Bun on the PATH of the caller", () => {
    it("prefers ~/.vite-plus/bin/bun to the other fallbacks, and gives Bun the fallback folders in order", async () => {
      const marker = path.join(newHome(), "ran");
      const bun = fakeBun(".vite-plus/bin", marker);
      fakeBun(".bun/bin", marker);
      fakeBun(".local/share/mise/shims", marker);

      await expect(withoutBun(marker)).resolves.toStrictEqual({
        path: fallbackPath(),
        ran: bun,
        status: 0,
      });
    });

    it.skipIf(HOMEBREW_BUN)(
      "prefers ~/.bun/bin/bun to a mise shim",
      async () => {
        const marker = path.join(newHome(), "ran");
        const bun = fakeBun(".bun/bin", marker);
        fakeBun(".local/share/mise/shims", marker);

        await expect(withoutBun(marker)).resolves.toStrictEqual({
          path: fallbackPath(),
          ran: bun,
          status: 0,
        });
      }
    );

    it.skipIf(HOMEBREW_BUN)(
      "uses the mise shim when it is the only Bun, and puts the shims last on PATH",
      async () => {
        const marker = path.join(newHome(), "ran");
        const shim = fakeBun(".local/share/mise/shims", marker);

        await expect(withoutBun(marker)).resolves.toStrictEqual({
          path: fallbackPath(),
          ran: shim,
          status: 0,
        });
      }
    );

    it.skipIf(HOMEBREW_BUN)(
      "prints bun not found and exits 1 when it finds no Bun",
      async () => {
        await expect(
          launch(BIN, { HOME: newHome(), PATH: "/usr/bin:/bin" })
        ).resolves.toStrictEqual({
          status: 1,
          stderr: "bun not found\n",
          stdout: `${JSON.stringify({ error: { code: "bad_args", message: "bun not found" } })}\n`,
        });
      }
    );
  });
});
