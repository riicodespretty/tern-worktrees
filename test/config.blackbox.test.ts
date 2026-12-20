import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  failed,
  runCli,
  succeeded,
  useCliSandbox,
  writeOptions,
} from "@test/blackbox.test-utils.ts";
import type { Sandbox } from "@test/sandbox.test-utils.ts";
import { contract, ghLog } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const DEFAULTS = {
  checkout: "auto",
  hotkeys: { new: ["cmd+shift+w"] },
  issueBranch: { fixLabels: ["bug", "fix", "regression", "hotfix"] },
  pool: true,
  rebuildable: {},
  setup: {},
  teardown: "worktree+merged-branch",
};

const SEGMENTS =
  'expected an array of path segments, each not empty, without "/", and not "." or ".."';

const write = (content: string) => (file: string) => {
  writeFileSync(file, content);
};

const INVALID: [string, (file: string) => void, string][] = [
  ["bad JSON", write("{"), "(root): invalid JSON: "],
  [
    "a directory in place of the file",
    (file) => {
      mkdirSync(file);
    },
    "(root): cannot read: ",
  ],
  ["an unknown key", write('{"nope":1}'), "nope: unknown key"],
  [
    "a bad teardown",
    write('{"teardown":"all"}'),
    "teardown: expected one of worktree, worktree+merged-branch, worktree+branch",
  ],
  [
    "a bad checkout",
    write('{"checkout":"copy"}'),
    "checkout: expected one of auto, linked",
  ],
  [
    "an empty rebuildable segment",
    write('{"rebuildable":{"acme/app":[""]}}'),
    `rebuildable.acme/app: ${SEGMENTS}`,
  ],
  [
    "a rebuildable segment with a slash",
    write('{"rebuildable":{"acme/app":["dist/cache"]}}'),
    `rebuildable.acme/app: ${SEGMENTS}`,
  ],
  [
    "a setup command with a line break",
    write('{"setup":{"acme/app":["npm ci\\nnpm test"]}}'),
    "setup.acme/app: expected commands without line breaks",
  ],
  [
    "a setup command with no text",
    write('{"setup":{"acme/app":[""]}}'),
    "setup.acme/app: expected an array of non-empty strings",
  ],
];

const EACH_COMMAND: [string, string[]][] = [
  ["create", ["--repo", ".", "--branch", "x"]],
  ["remove", ["/nowhere/x"]],
  ["list", []],
  ["branches", ["--repo", "."]],
  ["resolve", ["/nowhere"]],
  ["issue-ref", ["--", "#1"]],
  ["repos", []],
  ["clone", ["me/x"]],
  ["new-repo", ["me/x", "--visibility", "private"]],
  ["config", []],
  ["setup", []],
];

let sandbox: Sandbox;
let home: string;

const writeConfigDirOptions = (content: string) => {
  const folder = path.join(sandbox.configDir, "plugin-data", "tern-worktrees");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "config.json"), content);
};

describe("tern-wt config", () => {
  beforeEach(() => {
    ({ home, sandbox } = useCliSandbox());
  });

  it("prints the defaults of the contract fixture with no options file", async () => {
    await expect(runCli(["config"])).resolves.toStrictEqual(
      succeeded(contract("config", { home }))
    );
  });

  it("replaces only the default of a key that the file holds", async () => {
    writeOptions(sandbox, '{"teardown":"worktree+branch"}');
    await expect(runCli(["config"])).resolves.toStrictEqual(
      succeeded({
        ...DEFAULTS,
        cloneRoot: path.join(home, "Developer"),
        teardown: "worktree+branch",
      })
    );
  });

  it("replaces each default with the key of the file, and puts a cloneRoot with ~ below $HOME", async () => {
    writeOptions(
      sandbox,
      JSON.stringify({
        checkout: "linked",
        cloneRoot: "~/src",
        hotkeys: { new: ["ctrl+b>w"] },
        issueBranch: { fixLabels: [] },
        pool: false,
        rebuildable: { "acme/app": ["test-results"] },
        setup: { "acme/app": ["npm ci", "npm run build"] },
        teardown: "worktree",
      })
    );
    await expect(runCli(["config"])).resolves.toStrictEqual(
      succeeded({
        checkout: "linked",
        cloneRoot: path.join(home, "src"),
        hotkeys: { new: ["ctrl+b>w"] },
        issueBranch: { fixLabels: [] },
        pool: false,
        rebuildable: { "acme/app": ["test-results"] },
        setup: { "acme/app": ["npm ci", "npm run build"] },
        teardown: "worktree",
      })
    );
  });

  it.each(INVALID)(
    "fails with config_invalid that names the file and the key for %s",
    async (_label, make, reason) => {
      const file = path.join(sandbox.pluginData, "config.json");
      make(file);
      const { json, rest, status, stderr } = await runCli(["config"]);
      const message = stderr.trimEnd();
      expect({ json, rest, status }).toStrictEqual({
        json: { error: { code: "config_invalid", message } },
        rest: [""],
        status: 1,
      });
      expect(message.startsWith(`${file}: ${reason}`)).toBeTruthy();
    }
  );

  it("reads $TERN_PLUGIN_DATA/config.json before the file of $TERN_CONFIG_DIR", async () => {
    writeConfigDirOptions('{"teardown":"worktree+branch"}');
    writeOptions(sandbox, '{"teardown":"worktree"}');
    await expect(runCli(["config"])).resolves.toMatchObject({
      json: { teardown: "worktree" },
      status: 0,
    });
  });

  it("reads $TERN_CONFIG_DIR/plugin-data/tern-worktrees/config.json when TERN_PLUGIN_DATA is not set", async () => {
    writeConfigDirOptions('{"teardown":"worktree+branch"}');
    writeOptions(sandbox, '{"teardown":"worktree"}');
    vi.stubEnv("TERN_PLUGIN_DATA", undefined);
    await expect(runCli(["config"])).resolves.toMatchObject({
      json: { teardown: "worktree+branch" },
      status: 0,
    });
  });
});

describe("tern-wt with a bad options file", () => {
  beforeEach(() => {
    ({ sandbox } = useCliSandbox());
  });

  it.each(EACH_COMMAND)(
    "fails with config_invalid for %s and runs no gh",
    async (name, args) => {
      const file = writeOptions(sandbox, '{"nope":1}');
      await expect(runCli([name, ...args])).resolves.toStrictEqual(
        failed("config_invalid", `${file}: nope: unknown key`)
      );
      expect(ghLog()).toStrictEqual([]);
    }
  );
});
