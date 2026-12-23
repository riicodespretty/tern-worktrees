import {
  chmodSync,
  existsSync,
  mkdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { useHome } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  loadConfig,
  rebuildableSegments,
  setupCommands,
} from "@/config/config.ts";
import {
  envVar,
  expandHome,
  isUnder,
  makeTernWtHome,
  ompRootDir,
  pathConflict,
  pluginData,
  realpathOfExistingPart,
  slug,
  ternWtHome,
  userHome,
  worktreeOwner,
  worktreePath,
  worktreeRoot,
} from "@/config/paths/paths.ts";
import { CliError } from "@/core/proc/proc.ts";

const REAL_PLATFORM = process.platform;

const onPlatform = (platform: NodeJS.Platform) => {
  Object.defineProperty(process, "platform", { value: platform });
  onTestFinished(() => {
    Object.defineProperty(process, "platform", { value: REAL_PLATFORM });
  });
};

const DEFAULTS = {
  checkout: "auto",
  cloneRoot: "",
  hotkeys: { new: ["cmd+shift+w"] },
  issueBranch: { fixLabels: ["bug", "fix", "regression", "hotfix"] },
  pool: true,
  rebuildable: {},
  setup: {},
  teardown: "worktree+merged-branch",
};

const SEGMENTS =
  'expected an array of path segments, each not empty, without "/", and not "." or ".."';

const TEARDOWN =
  "expected one of worktree, worktree+merged-branch, worktree+branch";

const NON_EMPTY = "expected an array of non-empty strings";
const ONE_LINE = "expected commands without line breaks";
const STRINGS = "expected an array of strings";
const OBJECT = "expected an object";
const ABSOLUTE = "expected an absolute path or a path that starts with ~";

const failure = () => {
  try {
    loadConfig();
  } catch (error) {
    return error instanceof CliError ? [error.code, error.message] : error;
  }

  return null;
};

describe(loadConfig, () => {
  const user = useHome();
  const file = () => path.join(user.home, "plugin-data", "config.json");

  it("gives fresh defaults without a file", () => {
    const config = loadConfig();
    config.hotkeys.new.push("x");
    config.issueBranch.fixLabels.push("x");

    expect(loadConfig()).toStrictEqual({
      ...DEFAULTS,
      cloneRoot: path.join(user.home, "Developer"),
    });
  });

  it.each([
    [{ teardown: "worktree" }, { teardown: "worktree" }],
    [{ teardown: "worktree+branch" }, { teardown: "worktree+branch" }],
    [{ checkout: "linked" }, { checkout: "linked" }],
    [{ pool: false }, { pool: false }],
    [{ pool: true }, { pool: true }],
    [{ cloneRoot: "/src" }, { cloneRoot: "/src" }],
    [{ cloneRoot: "~/code" }, { cloneRoot: "$H/code" }],
    [{ hotkeys: {} }, {}],
    [{ hotkeys: { new: [] } }, { hotkeys: { new: [] } }],
    [{ issueBranch: {} }, {}],
    [
      { issueBranch: { fixLabels: ["d"] } },
      { issueBranch: { fixLabels: ["d"] } },
    ],
    [
      { setup: { "Me/App": ["npm ci", "npm test"], "me/empty": [] } },
      { setup: { "me/app": ["npm ci", "npm test"], "me/empty": [] } },
    ],
    [
      { rebuildable: { "Me/App": ["dist", ".cache"] } },
      { rebuildable: { "me/app": ["dist", ".cache"] } },
    ],
  ])("reads %j", (value, expected) => {
    user.config(value);

    expect(JSON.stringify(loadConfig())).toBe(
      JSON.stringify({
        ...DEFAULTS,
        cloneRoot: path.join(user.home, "Developer"),
        ...expected,
      }).replaceAll("$H", user.home)
    );
  });

  it.each([
    ["[]", `(root): ${OBJECT}`],
    ["null", `(root): ${OBJECT}`],
    ['{"teardown":"all"}', `teardown: ${TEARDOWN}`],
    ['{"teardown":1}', `teardown: ${TEARDOWN}`],
    ['{"checkout":"ovnfs"}', "checkout: expected one of auto, linked"],
    ['{"pool":"no"}', "pool: expected a boolean"],
    ['{"cloneRoot":""}', "cloneRoot: expected a non-empty string"],
    ['{"cloneRoot":3}', "cloneRoot: expected a non-empty string"],
    ['{"cloneRoot":"relative/dir"}', `cloneRoot: ${ABSOLUTE}`],
    ['{"cloneRoot":"~other/dir"}', `cloneRoot: ${ABSOLUTE}`],
    ['{"hotkeys":[]}', `hotkeys: ${OBJECT}`],
    ['{"hotkeys":null}', `hotkeys: ${OBJECT}`],
    ['{"hotkeys":{"new":"w"}}', `hotkeys.new: ${STRINGS}`],
    ['{"hotkeys":{"new":["w",2]}}', `hotkeys.new: ${STRINGS}`],
    ['{"hotkeys":{"new":[],"close":[]}}', "hotkeys.close: unknown key"],
    ['{"issueBranch":true}', `issueBranch: ${OBJECT}`],
    ['{"issueBranch":{"fixLabels":null}}', `issueBranch.fixLabels: ${STRINGS}`],
    ['{"issueBranch":{"extra":true}}', "issueBranch.extra: unknown key"],
    ['{"setup":[]}', `setup: ${OBJECT}`],
    ['{"setup":{"app":["npm ci"]}}', "setup.app: expected <owner>/<name>"],
    ['{"setup":{"me/app":"npm ci"}}', `setup.me/app: ${NON_EMPTY}`],
    ['{"setup":{"me/app":["npm ci",3]}}', `setup.me/app: ${NON_EMPTY}`],
    ['{"setup":{"me/app":["npm ci",""]}}', `setup.me/app: ${NON_EMPTY}`],
    ['{"setup":{"me/app":["a\\nb"]}}', `setup.me/app: ${ONE_LINE}`],
    ['{"setup":{"me/app":["a","b\\r"]}}', `setup.me/app: ${ONE_LINE}`],
    [
      '{"setup":{"Me/App":["a"],"me/app":["b"]}}',
      "setup.me/app: duplicates setup.Me/App",
    ],
    ['{"rebuildable":null}', `rebuildable: ${OBJECT}`],
    ['{"rebuildable":{"me/app":"x"}}', `rebuildable.me/app: ${SEGMENTS}`],
    ...["", ".", "..", "a/b"].map((segment) => [
      `{"rebuildable":{"me/app":["x","${segment}"]}}`,
      `rebuildable.me/app: ${SEGMENTS}`,
    ]),
    [
      '{"rebuildable":{"Me/App":["x"],"me/app":["y"]}}',
      "rebuildable.me/app: duplicates rebuildable.Me/App",
    ],
    ['{"teardown":"worktree","extra":true}', "extra: unknown key"],
    ['{"zz":1,"teardown":"all"}', "zz: unknown key"],
    [
      '{"checkout":1,"teardown":"all"}',
      "checkout: expected one of auto, linked",
    ],
    ["{not json", "(root): invalid JSON: SyntaxError: "],
  ])("rejects %s", (text, reason) => {
    writeFileSync(file(), text);

    // SAFETY: `failure` gives the code and message of a `CliError`.
    const [code, message] = failure() as string[];

    expect([
      code,
      message.slice(0, file().length + reason.length + 2),
    ]).toStrictEqual(["config_invalid", `${file()}: ${reason}`]);
  });

  it("rejects a file that it cannot read", () => {
    writeFileSync(file(), "{}");
    chmodSync(file(), 0o000);

    expect(failure()).toStrictEqual([
      "config_invalid",
      expect.stringContaining(`${file()}: (root): cannot read: Error: EACCES`),
    ]);
  });

  it("finds the lists of a repository without case, and none for an unknown one", () => {
    user.config({
      rebuildable: { "Me/App": ["dist"] },
      setup: { "me/app": ["a"] },
    });
    const config = loadConfig();
    const ref = { name: "APP", owner: "me" };
    const other = { name: "x", owner: "me" };

    expect([
      setupCommands(config, ref),
      setupCommands(config, other),
      rebuildableSegments(config, ref),
      rebuildableSegments(config, other),
      rebuildableSegments(config, null),
    ]).toStrictEqual([["a"], [], ["dist"], [], []]);
  });
});

describe("paths", () => {
  const user = useHome();

  it("reads an empty env var as unset, and HOME at call time", () => {
    vi.stubEnv("X_SET", "v");
    vi.stubEnv("X_EMPTY", "");

    expect([envVar("X_SET"), envVar("X_EMPTY"), userHome()]).toStrictEqual([
      "v",
      undefined,
      user.home,
    ]);

    vi.stubEnv("HOME", "");

    expect(userHome()).toBe(homedir());
  });

  it.each([
    [{ TERN_WT_HOME: "/wt" }, "/wt", "/pd"],
    [
      { TERN_WT_HOME: "", TERN_PLUGIN_DATA: "" },
      "$H/.tern-wt",
      "/cfg/plugin-data/tern-worktrees",
    ],
  ])("finds the tern-wt and plugin data folders with %j", (env, home, data) => {
    vi.stubEnv("TERN_PLUGIN_DATA", "/pd");
    vi.stubEnv("TERN_CONFIG_DIR", "/cfg");

    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value);
    }

    expect([ternWtHome(), pluginData()]).toStrictEqual([
      home.replace("$H", user.home),
      data,
    ]);
  });

  it.each([
    ["darwin", {}, "$H/Library/Application Support/Tern"],
    ["linux", {}, "$H/.local/state/tern"],
    ["linux", { XDG_STATE_HOME: "/state" }, "/state/tern"],
  ] as const)(
    "finds the Tern state folder on %s with %j",
    (platform, env, dir) => {
      onPlatform(platform);
      vi.stubEnv("TERN_PLUGIN_DATA", "");
      vi.stubEnv("TERN_CONFIG_DIR", "");
      vi.stubEnv("XDG_STATE_HOME", "");

      for (const [name, value] of Object.entries(env)) {
        vi.stubEnv(name, value);
      }

      expect(pluginData()).toBe(
        path.join(dir.replace("$H", user.home), "plugin-data", "tern-worktrees")
      );
    }
  );

  it.each([
    ["~", "$H"],
    ["~/a/b", "$H/a/b"],
    ["~other/a", "~other/a"],
    ["/a/~/b", "/a/~/b"],
  ])("expands %j to %j", (target, expected) => {
    expect(expandHome(target)).toBe(expected.replace("$H", user.home));
  });

  it("resolves links, also of paths that are not on disk, and compares whole segments", () => {
    const real = path.join(user.home, "real");
    mkdirSync(path.join(real, "a"), { recursive: true });
    symlinkSync(real, path.join(user.home, "link"));
    const link = path.join(user.home, "link");

    expect(realpathOfExistingPart(path.join(link, "a", "new", "x"))).toBe(
      path.join(realpathOfExistingPart(real), "a", "new", "x")
    );
    expect([
      isUnder(path.join(link, "a", "new"), real),
      isUnder(real, link),
      isUnder(`${real}-other`, real),
      isUnder(user.home, real),
      isUnder("/x", "/"),
    ]).toStrictEqual([true, true, false, false, true]);
  });

  it("makes a missing tern-wt folder with mode 700 only for a folder in it", () => {
    const home = path.join(user.home, "fresh", "tern-wt");
    vi.stubEnv("TERN_WT_HOME", home);
    makeTernWtHome(`${home}-other/x`);

    expect(existsSync(path.dirname(home))).toBeFalsy();

    makeTernWtHome(path.join(home, "worktrees", "x"));

    expect([
      statSync(home).mode.toString(8).slice(-3),
      existsSync(path.join(home, "worktrees")),
    ]).toStrictEqual(["700", false]);
  });

  it("names the worktree path, its slug and its conflict", () => {
    const root = { dir: "/wt", omp: false };

    expect([slug("a/b/c"), worktreePath(root, "app", "fix/x")]).toStrictEqual([
      "a-b-c",
      "/wt/app/fix-x",
    ]);
    expect(pathConflict("/p", "b")).toStrictEqual(
      new CliError("path_conflict", "/p exists and is not the worktree of b", {
        path: "/p",
      })
    );
  });

  it.each([
    [true, "/omp/wt/app/fx", "tern"],
    [true, "/omp/wt/app/fx/", "tern"],
    [true, "/omp/wt/7-abc", "omp"],
    [true, "/omp/wt/other/fx", "omp"],
    [true, "/omp/wt/app/fx/deeper", "omp"],
    [true, "/elsewhere/app/fx", null],
    [false, "/omp/wt/app/fx", "tern"],
    [false, "/omp/wt/other/fx", null],
  ])("owns the worktree at %s with omp %s: %s", (omp, dir, expected) => {
    expect(worktreeOwner({ dir: "/omp/wt", omp }, "/src/app", dir)).toBe(
      expected
    );
  });

  it("owns a worktree through a link of the root", () => {
    mkdirSync(path.join(user.home, "real", "app", "fx"), { recursive: true });
    symlinkSync(path.join(user.home, "real"), path.join(user.home, "link"));

    expect(
      worktreeOwner(
        { dir: path.join(user.home, "link"), omp: true },
        "/src/app",
        path.join(user.home, "real", "app", "fx")
      )
    ).toBe("tern");
  });
});

describe(ompRootDir, () => {
  const user = useHome();
  const at = (text: string) => text.replaceAll("$H", user.home);

  const rootWith = (base: string | null, env: string, onDisk = "") => {
    for (const pair of env.split(";").filter(Boolean)) {
      const [name, value = ""] = pair.split("=");
      vi.stubEnv(name, at(value));
    }

    if (onDisk !== "") {
      mkdirSync(at(onDisk), { recursive: true });
    }

    return ompRootDir(base === null ? null : at(base));
  };

  it.each([
    ["/abs", "/abs"],
    ["  /with space/wt/  ", "/with space/wt"],
    ["/a//b/../c/", "/a/c"],
    ["~", "$H"],
    ["~/wt/", "$H/wt"],
    ["~\\wt", "$H\\wt"],
    ["/srv/~/wt", "/srv/~/wt"],
    ["/", "/"],
  ])("reads the override %j as %j", (value, expected) => {
    expect([
      rootWith(null, `OMP_WORKTREE_DIR=${value}`),
      rootWith(value, "OMP_WORKTREE_DIR="),
    ]).toStrictEqual([at(expected), at(expected)]);
  });

  it.each(["   ", "relative/wt", "~user/wt"])(
    "skips the override %j",
    (value) => {
      expect([
        rootWith("/base", `OMP_WORKTREE_DIR=${value}`),
        rootWith(value, "OMP_WORKTREE_DIR="),
      ]).toStrictEqual(["/base", at("$H/.omp/wt")]);
    }
  );

  it.each([
    ["", ".omp"],
    ["PI_CONFIG_DIR=.other", ".other"],
    ["PI_CONFIG_DIR=", ".omp"],
    ["OMP_PROFILE= work ", ".omp/profiles/work"],
    ["PI_PROFILE=legacy", ".omp/profiles/legacy"],
    ["OMP_PROFILE=work;PI_PROFILE=legacy", ".omp/profiles/work"],
    ["OMP_PROFILE=;PI_PROFILE=legacy", ".omp"],
    ...[
      "default",
      "Work",
      "work.",
      "con",
      "lpt1.txt",
      "com1",
      "a".repeat(65),
    ].map((name) => [`OMP_PROFILE=${name}`, ".omp"]),
    ["OMP_PROFILE=console", ".omp/profiles/console"],
    ["OMP_PROFILE=falcon", ".omp/profiles/falcon"],
    ["OMP_PROFILE=w;PI_CONFIG_DIR=.o", ".o/profiles/w"],
  ])("finds the default root with %j in ~/%s", (env, dir) => {
    expect(rootWith(null, env)).toBe(at(`$H/${dir}/wt`));
  });

  const AGENT = "PI_CODING_AGENT_DIR";

  it.each([
    ["linux", "", "xdg/omp", "xdg/omp"],
    ["darwin", "", "xdg/omp", "xdg/omp"],
    ["win32", "", "xdg/omp", ".omp"],
    ["linux", "", "", ".omp"],
    ["linux", "XDG_DATA_HOME=", "xdg/omp", ".omp"],
    ["linux", "OMP_PROFILE=w", "xdg/omp/profiles/w", "xdg/omp/profiles/w"],
    ["linux", "OMP_PROFILE=w", "xdg/omp", ".omp/profiles/w"],
    ["linux", `${AGENT}=/agent`, "xdg/omp", ".omp"],
    ["linux", `${AGENT}=$H/.omp/agent`, "xdg/omp", "xdg/omp"],
    ["linux", `${AGENT}=`, "xdg/omp", "xdg/omp"],
    [
      "linux",
      `OMP_PROFILE=w;${AGENT}=/agent`,
      "xdg/omp/profiles/w",
      "xdg/omp/profiles/w",
    ],
    [
      "linux",
      `OMP_PROFILE=;PI_PROFILE=w;${AGENT}=$H/.omp/profiles/w/agent`,
      "xdg/omp",
      "xdg/omp",
    ],
    [
      "linux",
      `OMP_PROFILE=;PI_PROFILE=v;${AGENT}=$H/.omp/profiles/w/agent`,
      "xdg/omp",
      ".omp",
    ],
  ] as const)(
    "on %s with %j and ~/%s, uses ~/%s/wt",
    (platform, env, onDisk, dir) => {
      onPlatform(platform);

      expect(
        rootWith(null, `XDG_DATA_HOME=$H/xdg;${env}`, onDisk && `$H/${onDisk}`)
      ).toBe(at(`$H/${dir}/wt`));
    }
  );
});

describe(worktreeRoot, () => {
  const user = useHome();

  it("uses TERN_WT_HOME, else the omp root, else ~/.tern-wt", async () => {
    const omp = fakeTool("omp", (_args, cwd) => ({
      stdout: `{"worktree.base":{"value":"${cwd}omp-base"}}`,
    }));

    await expect(worktreeRoot()).resolves.toStrictEqual({
      dir: path.join(user.home, "tern-wt", "worktrees"),
      omp: false,
    });

    vi.stubEnv("TERN_WT_HOME", "");

    await expect(worktreeRoot()).resolves.toStrictEqual({
      dir: "/omp-base",
      omp: true,
    });

    vi.stubEnv("TERN_WT_OMP", path.join(user.home, "missing"));
    vi.stubEnv("PATH", "");

    await expect(worktreeRoot()).resolves.toStrictEqual({
      dir: path.join(user.home, ".tern-wt", "worktrees"),
      omp: false,
    });
    expect(omp.calls).toStrictEqual([["config", "list", "--json"]]);
  });

  it.each([
    [{ status: 2, stderr: "boom\n" }, "omp config list failed: boom"],
    [{ status: 3 }, "omp config list failed: exit 3"],
    [{ stdout: "[]" }, "omp config list printed no JSON object"],
    [{ stdout: "nope" }, "omp config list printed no JSON object"],
  ])("fails omp_failed when omp answers %j", async (answer, warning) => {
    fakeTool("omp", () => answer);
    vi.stubEnv("TERN_WT_HOME", "");

    await expect(worktreeRoot()).rejects.toStrictEqual(
      new CliError("omp_failed", `${warning}; the omp worktree root is unknown`)
    );
  });

  it("gives the omp_failed envelope through the CLI, and lists nothing", async () => {
    fakeTool("omp", () => ({ status: 2, stderr: "boom\n" }));
    vi.stubEnv("TERN_WT_HOME", "");

    const message =
      "omp config list failed: boom; the omp worktree root is unknown";

    await expect(user.cli("list")).resolves.toStrictEqual({
      code: 1,
      json: { error: { code: "omp_failed", message } },
      stderr: `${message}\n`,
      stdout: `${JSON.stringify({ error: { code: "omp_failed", message } })}\n`,
    });
  });
});
