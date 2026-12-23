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

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const BIN = path.resolve(import.meta.dirname, "..", "bin", "tern-wt");
const HOMEBREW_BUN = existsSync("/opt/homebrew/bin/bun");

const RESOLVED = `${JSON.stringify({ repos: [{ dir: "/tmp", name: null, origin: null, owner: null, root: null }] })}\n`;

interface LaunchResult {
  status: number | null;
  stderr: string;
  stdout: string;
}

interface PathOrder {
  caller: boolean;
  fallback: boolean;
  status: number | null;
}

interface BunProbe {
  expectedPath: string;
  expectedRan: string;
  path: string;
  ran: string;
  status: number | null;
}

const makeHome = (homes: string[]) => {
  const dir = mkdtempSync(
    path.join(realpathSync(tmpdir()), "tern-wt-launcher-")
  );

  homes.push(dir);

  return dir;
};

const launch = async (
  home: string,
  bin: string,
  env: Record<string, string>,
  cwd = "/"
) => {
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

const fakeBun = (home: string, folder: string, marker: string) =>
  script(
    path.join(home, folder),
    "bun",
    `printf '%s\\n%s\\n' "$0" "$PATH" > '${marker}'`
  );

const fallbackPath = (home: string) =>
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

const probeWithoutBun = async (homes: string[], folders: readonly string[]) => {
  const home = makeHome(homes);
  const marker = path.join(home, "ran");
  const bins = folders.map((folder) => fakeBun(home, folder, marker));
  const { status } = await launch(home, BIN, { PATH: "/usr/bin:/bin" });
  const [ran = "", pathLine = ""] = readFileSync(marker, "utf-8").split("\n");

  return {
    expectedPath: fallbackPath(home),
    expectedRan: bins[0],
    path: pathLine,
    ran,
    status,
  } satisfies BunProbe;
};

const LINK_KINDS = ["the file", "a link", "a link to a link"] as const;

describe("bin/tern-wt launcher", () => {
  const homes: string[] = [];
  const linkRuns = new Map<(typeof LINK_KINDS)[number], LaunchResult>();

  let pathOrder: PathOrder = {
    caller: false,
    fallback: true,
    status: -1,
  };

  let vitePlusBun: BunProbe = {
    expectedPath: "",
    expectedRan: "",
    path: "",
    ran: "",
    status: null,
  };

  let userBun: BunProbe = {
    expectedPath: "",
    expectedRan: "",
    path: "",
    ran: "",
    status: null,
  };

  let miseBun: BunProbe = {
    expectedPath: "",
    expectedRan: "",
    path: "",
    ran: "",
    status: null,
  };

  let noBun: LaunchResult = { status: null, stderr: "", stdout: "" };

  beforeAll(async () => {
    const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf-8",
    }).trim();

    const runLinkKind = async (kind: (typeof LINK_KINDS)[number]) => {
      const dir = makeHome(homes);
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

      linkRuns.set(kind, await launch(dir, bins[kind], {}, dir));
    };

    const runPathOrder = async () => {
      const home = makeHome(homes);

      const mark = (name: string) =>
        `: > '${path.join(home, name)}'; exec '${realGit}' "$@"`;

      script(path.join(home, ".local", "bin"), "git", mark("fallback-ran"));
      const caller = path.join(home, "caller");
      script(caller, "git", mark("caller-ran"));

      const { status } = await launch(home, BIN, {
        PATH: `${caller}:${process.env.PATH}`,
      });

      pathOrder = {
        caller: existsSync(path.join(home, "caller-ran")),
        fallback: existsSync(path.join(home, "fallback-ran")),
        status,
      };
    };

    await Promise.all([
      ...LINK_KINDS.map(runLinkKind),
      runPathOrder(),
      (async () => {
        vitePlusBun = await probeWithoutBun(homes, [
          ".vite-plus/bin",
          ".bun/bin",
          ".local/share/mise/shims",
        ]);
      })(),
      ...(HOMEBREW_BUN
        ? []
        : [
            (async () => {
              userBun = await probeWithoutBun(homes, [
                ".bun/bin",
                ".local/share/mise/shims",
              ]);
            })(),
            (async () => {
              miseBun = await probeWithoutBun(homes, [
                ".local/share/mise/shims",
              ]);
            })(),
            (async () => {
              noBun = await launch(makeHome(homes), BIN, {
                PATH: "/usr/bin:/bin",
              });
            })(),
          ]),
    ]);
  });

  afterAll(() => {
    for (const dir of homes) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it.each(LINK_KINDS)("runs from a different folder through %s", (kind) => {
    expect(linkRuns.get(kind)).toStrictEqual({
      status: 0,
      stderr: "",
      stdout: RESOLVED,
    });
  });

  it("keeps the PATH of the caller ahead of the fallback dirs of the shim", () => {
    expect(pathOrder).toStrictEqual({
      caller: true,
      fallback: false,
      status: 0,
    });
  });

  describe("without Bun on the PATH of the caller", () => {
    it("prefers ~/.vite-plus/bin/bun to the other fallbacks, and gives Bun the fallback folders in order", () => {
      expect({
        path: vitePlusBun.path,
        ran: vitePlusBun.ran,
        status: vitePlusBun.status,
      }).toStrictEqual({
        path: vitePlusBun.expectedPath,
        ran: vitePlusBun.expectedRan,
        status: 0,
      });
    });

    it.skipIf(HOMEBREW_BUN)("prefers ~/.bun/bin/bun to a mise shim", () => {
      expect({
        path: userBun.path,
        ran: userBun.ran,
        status: userBun.status,
      }).toStrictEqual({
        path: userBun.expectedPath,
        ran: userBun.expectedRan,
        status: 0,
      });
    });

    it.skipIf(HOMEBREW_BUN)(
      "uses the mise shim when it is the only Bun, and puts the shims last on PATH",
      () => {
        expect({
          path: miseBun.path,
          ran: miseBun.ran,
          status: miseBun.status,
        }).toStrictEqual({
          path: miseBun.expectedPath,
          ran: miseBun.expectedRan,
          status: 0,
        });
      }
    );

    it.skipIf(HOMEBREW_BUN)(
      "prints bun not found and exits 1 when it finds no Bun",
      () => {
        expect(noBun).toStrictEqual({
          status: 1,
          stderr: "bun not found\n",
          stdout: `${JSON.stringify({ error: { code: "bad_args", message: "bun not found" } })}\n`,
        });
      }
    );
  });
});
