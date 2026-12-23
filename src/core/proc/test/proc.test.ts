import { spawn } from "node:child_process";
import { mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useHome } from "@test/harness/repo.ts";
import {
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import {
  gitProgram,
  isExecutableFile,
  run,
  useSpawner,
} from "@/core/proc/proc.ts";
import type { DiskReader } from "@/core/proc/proc.ts";

const XCODE = "/Applications/Xcode.app/Contents/Developer/usr/bin/git";
const TOOLS = "/Library/Developer/CommandLineTools/usr/bin/git";
const SELECT_LINK = "/var/db/xcode_select_link";

const fakeDisk = (files: string[], selected: string | null) =>
  ({
    isExecutable: (file) => files.includes(file),
    readLink: (file) => (file === SELECT_LINK ? selected : null),
  }) satisfies DiskReader;

const onPlatform = (platform: NodeJS.Platform) => {
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: platform });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", { value: real });
  });
};

const script = (dir: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "git"), `#!/bin/sh\necho ${text} "$@"\n`, {
    mode: 0o755,
  });
};

const shimFirst = process.env.PATH?.split(path.delimiter)
  .map((dir) => path.join(dir, "git"))
  .find(isExecutableFile);

describe(gitProgram, () => {
  const user = useHome();

  it.each<
    [
      string,
      NodeJS.Platform,
      NodeJS.ProcessEnv,
      string[],
      string | null,
      string,
    ]
  >([
    [
      "the Xcode git for the shim",
      "darwin",
      { PATH: "/nowhere:/usr/bin" },
      ["/usr/bin/git", XCODE, TOOLS],
      null,
      XCODE,
    ],
    [
      "git off macOS",
      "linux",
      { PATH: "/usr/bin" },
      ["/usr/bin/git", XCODE],
      null,
      "git",
    ],
    [
      "git when another git comes first",
      "darwin",
      { PATH: "/opt/bin:/usr/bin" },
      ["/opt/bin/git", "/usr/bin/git", XCODE],
      null,
      "git",
    ],
    [
      "git when a relative folder comes first",
      "darwin",
      { PATH: "bin:/usr/bin" },
      ["/usr/bin/git", XCODE],
      null,
      "git",
    ],
    [
      "git with no git on PATH",
      "darwin",
      { PATH: "/usr/bin" },
      [XCODE],
      null,
      "git",
    ],
    ["git with no PATH", "darwin", {}, ["/usr/bin/git", XCODE], null, "git"],
    [
      "the git of DEVELOPER_DIR",
      "darwin",
      { DEVELOPER_DIR: "/d", PATH: "/usr/bin" },
      ["/usr/bin/git", "/d/usr/bin/git", XCODE],
      "/s",
      "/d/usr/bin/git",
    ],
    [
      "git when DEVELOPER_DIR has none",
      "darwin",
      { DEVELOPER_DIR: "/d", PATH: "/usr/bin" },
      ["/usr/bin/git", XCODE],
      null,
      "git",
    ],
    [
      "the Xcode git for an empty DEVELOPER_DIR",
      "darwin",
      { DEVELOPER_DIR: "", PATH: "/usr/bin" },
      ["/usr/bin/git", XCODE],
      null,
      XCODE,
    ],
    [
      "the git of the selected folder",
      "darwin",
      { PATH: "/usr/bin" },
      ["/usr/bin/git", "/s/usr/bin/git", XCODE],
      "/s",
      "/s/usr/bin/git",
    ],
    [
      "the git of a relative link",
      "darwin",
      { PATH: "/usr/bin" },
      ["/usr/bin/git", "/var/s/usr/bin/git"],
      "../s",
      "/var/s/usr/bin/git",
    ],
    [
      "git when the selected folder has none",
      "darwin",
      { PATH: "/usr/bin" },
      ["/usr/bin/git", XCODE],
      "/s",
      "git",
    ],
    [
      "the Command Line Tools git without Xcode",
      "darwin",
      { PATH: "/usr/bin" },
      ["/usr/bin/git", TOOLS],
      null,
      TOOLS,
    ],
    [
      "git with no developer folder",
      "darwin",
      { PATH: "/usr/bin" },
      ["/usr/bin/git"],
      null,
      "git",
    ],
  ])("gives %s", (_name, platform, env, files, selected, expected) => {
    expect(gitProgram(platform, env, fakeDisk(files, selected))).toBe(expected);
  });

  it("runs git from DEVELOPER_DIR, else as xcode-select gives it, on macOS when PATH gives the shim", async () => {
    onPlatform("darwin");
    script(path.join(user.home, "d", "usr", "bin"), "developer");
    vi.stubEnv("PATH", `/usr/bin:${user.home}`);
    vi.stubEnv("DEVELOPER_DIR", path.join(user.home, "d"));
    const developer = await run(["git", "a"]);
    vi.stubEnv("DEVELOPER_DIR", undefined);
    const selected = await run(["git", "--version"]);

    expect(developer.stdout).toBe("developer a\n");
    expect(selected.stdout).toMatch(/^git version/u);
  });

  it("finds the git again only when PATH or DEVELOPER_DIR changes", async () => {
    onPlatform("darwin");
    const firstDir = path.join(user.home, "p1");
    mkdirSync(firstDir, { recursive: true });
    script(path.join(user.home, "d", "usr", "bin"), "developer");
    vi.stubEnv("PATH", `${firstDir}:/usr/bin`);
    vi.stubEnv("DEVELOPER_DIR", path.join(user.home, "d"));
    const first = await run(["git", "a"]);
    script(firstDir, "p1");
    const cached = await run(["git", "b"]);

    expect(first.stdout).toBe("developer a\n");
    expect(cached.stdout).toBe("developer b\n");

    vi.stubEnv("DEVELOPER_DIR", path.join(user.home, "d2"));
    const updatedDev = await run(["git", "c"]);

    expect(updatedDev.stdout).toBe("p1 c\n");

    script(path.join(user.home, "p2"), "p2");
    vi.stubEnv("PATH", path.join(user.home, "p2"));
    const updatedPath = await run(["git", "d"]);

    expect(updatedPath.stdout).toBe("p2 d\n");
  });

  describe(useSpawner, () => {
    const seen: string[] = [];

    beforeAll(async () => {
      // SAFETY: delegates directly to real `spawn` after recording the command.
      const restore = useSpawner(((
        command: string,
        args: readonly string[] = [],
        options: Parameters<typeof spawn>[2] = {}
      ) => {
        seen.push(command);

        return spawn(command, args, options);
      }) as typeof spawn);

      try {
        await run(["/bin/echo", "hi"]);
      } finally {
        restore();
      }

      await run(["/bin/echo", "after"]);
    });

    it("replaces and puts back the process spawner", () => {
      expect(seen).toStrictEqual(["/bin/echo"]);
    });
  });
});

describe("git on this machine", () => {
  it.skipIf(process.platform !== "darwin" || shimFirst !== "/usr/bin/git")(
    "runs the git that xcrun selects, with the exec path of the shim",
    async () => {
      const realDisk: DiskReader = {
        isExecutable: isExecutableFile,
        readLink: (file) => {
          try {
            return readlinkSync(file);
          } catch {
            return null;
          }
        },
      };

      const [xcrun, direct, shim] = await Promise.all([
        run(["xcrun", "-f", "git"]),
        run(["git", "--exec-path"]),
        run(["/usr/bin/git", "--exec-path"]),
      ]);

      expect(gitProgram(process.platform, process.env, realDisk)).toBe(
        xcrun.stdout.trim()
      );
      expect(direct.stdout).toBe(shim.stdout);
    }
  );
});
