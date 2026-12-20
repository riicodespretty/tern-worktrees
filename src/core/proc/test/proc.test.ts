import {
  accessSync,
  mkdirSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { gitProgram, isExecutableFile, run } from "@/core/proc/proc.ts";
import type { DiskReader } from "@/core/proc/proc.ts";

const XCODE = "/Applications/Xcode.app/Contents/Developer/usr/bin/git";
const TOOLS = "/Library/Developer/CommandLineTools/usr/bin/git";
const SELECT_LINK = "/var/db/xcode_select_link";

vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal();

  const spied = {
    accessSync: vi.fn<typeof actual.accessSync>(actual.accessSync),
  };

  return { ...actual, ...spied, default: { ...actual, ...spied } };
});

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

const gitReads = () =>
  vi
    .mocked(accessSync)
    .mock.calls.filter(([file]) => path.basename(String(file)) === "git")
    .length;

const shimFirst = process.env.PATH?.split(path.delimiter)
  .map((dir) => path.join(dir, "git"))
  .find(isExecutableFile);

describe(gitProgram, () => {
  const repo = useRepo("plain");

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

  it("tells an executable file, or a link to one", () => {
    const bin = path.join(repo.home, "bin");
    mkdirSync(path.join(bin, "dir"), { recursive: true });
    writeFileSync(path.join(bin, "tool"), "#!/bin/sh\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "plain"), "");
    symlinkSync(path.join(bin, "tool"), path.join(bin, "link"));
    expect(
      ["tool", "link", "plain", "dir", "missing"].map((name) =>
        isExecutableFile(path.join(bin, name))
      )
    ).toStrictEqual([true, true, false, false, false]);
  });

  it("runs git from DEVELOPER_DIR, else as xcode-select gives it, on macOS when PATH gives the shim", async () => {
    onPlatform("darwin");
    script(path.join(repo.home, "d", "usr", "bin"), "developer");
    vi.stubEnv("PATH", `/usr/bin:${repo.home}`);
    vi.stubEnv("DEVELOPER_DIR", path.join(repo.home, "d"));
    const developer = await run(["git", "a"]);
    vi.stubEnv("DEVELOPER_DIR", undefined);
    const selected = await run(["git", "--version"]);

    expect(developer.stdout).toBe("developer a\n");
    expect(selected.stdout).toMatch(/^git version/u);
  });

  it("finds the git again only when PATH or DEVELOPER_DIR changes", async () => {
    script(path.join(repo.home, "fake"), "fake");
    vi.stubEnv("PATH", path.join(repo.home, "fake"));
    const fake = await run(["git", "x"]);
    const reads = gitReads();
    await run(["git", "y"]);

    expect(fake.stdout).toBe("fake x\n");
    expect(gitReads()).toBe(reads);

    vi.stubEnv("DEVELOPER_DIR", repo.home);
    await run(["git", "z"]);
    expect(gitReads()).toBeGreaterThan(reads);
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
