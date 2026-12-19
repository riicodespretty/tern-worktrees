import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { contract, REPO_DIR, useSandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { main } from "@/cli/cli.ts";
import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/config/config.ts";
import { loadConfig, TEARDOWNS } from "@/config/config.ts";

let file = "";

const hotkeysDefaultKeys = () => {
  const source = readFileSync(
    path.join(REPO_DIR, "lib", "hotkeys.luau"),
    "utf-8"
  );

  const literal =
    /^local DEFAULT_KEYS = \{(?<keys>[^}]*)\}$/mu.exec(source)?.groups?.keys ??
    "";

  return [...literal.matchAll(/"(?<key>[^"]*)"/gu)].map(
    (match) => match.groups?.key ?? ""
  );
};

const teardownPolicyKeys = (name: "CHECKOUT_POLICY" | "POLICY") => {
  const source = readFileSync(
    path.join(REPO_DIR, "lib", "teardown.luau"),
    "utf-8"
  );

  const literal =
    new RegExp(`^local ${name} = \\{(?<entries>[^}]*)\\}$`, "mu").exec(source)
      ?.groups?.entries ?? "";

  return [
    ...literal.matchAll(/^\t(?:\["(?<quoted>[^"]*)"\]|(?<bare>\w+)) =/gmu),
  ].map((match) => match.groups?.quoted ?? match.groups?.bare ?? "");
};

describe("config command", () => {
  beforeEach(() => {
    file = path.join(useSandbox().pluginData, "config.json");
    vi.stubEnv("HOME", "/home/me");
  });

  it("gives the options with each default filled in without a file", async () => {
    await expect(cliJson(["config"])).resolves.toStrictEqual(
      contract("config", { home: "/home/me" })
    );
  });

  it("gives the values of the options file", () => {
    writeFileSync(
      file,
      JSON.stringify({
        checkout: "linked",
        cloneRoot: "/src",
        hotkeys: { new: ["ctrl+g"] },
        issueBranch: { fixLabels: ["defect"] },
        rebuildable: { "o/n": ["dist"] },
        setup: { "o/n": ["npm ci"] },
        teardown: "worktree+branch",
      })
    );
    expect(run([])).toStrictEqual({
      checkout: "linked",
      cloneRoot: "/src",
      hotkeys: { new: ["ctrl+g"] },
      issueBranch: { fixLabels: ["defect"] },
      rebuildable: { "o/n": ["dist"] },
      setup: { "o/n": ["npm ci"] },
      teardown: "worktree+branch",
    });
  });

  it("prints the options as one JSON line through main", async () => {
    writeFileSync(file, JSON.stringify({ teardown: "worktree" }));
    await expect(main(["config"], () => "")).resolves.toStrictEqual({
      code: 0,
      stderr: "",
      stdout: `${JSON.stringify({
        checkout: "auto",
        cloneRoot: "/home/me/Developer",
        hotkeys: { new: ["cmd+shift+w"] },
        issueBranch: { fixLabels: ["bug", "fix", "regression", "hotfix"] },
        rebuildable: {},
        setup: {},
        teardown: "worktree",
      })}\n`,
    });
  });

  it("fails config_invalid through main on a bad options file", async () => {
    writeFileSync(file, JSON.stringify({ teardown: "all" }));
    const message = `${file}: teardown: expected one of worktree, worktree+merged-branch, worktree+branch`;
    await expect(main(["config"], () => "")).resolves.toStrictEqual({
      code: 1,
      stderr: `${message}\n`,
      stdout: `${JSON.stringify({ error: { code: "config_invalid", message } })}\n`,
    });
  });

  it("keeps the hotkeys default of lib/hotkeys.luau equal to the default of the options file", () => {
    expect(hotkeysDefaultKeys()).toStrictEqual(loadConfig().hotkeys.new);
  });

  it.each(["POLICY", "CHECKOUT_POLICY"] as const)(
    "keeps the keys of %s in lib/teardown.luau equal to the teardown values of the options file",
    (name) => {
      expect(new Set(teardownPolicyKeys(name))).toStrictEqual(
        new Set(TEARDOWNS)
      );
    }
  );
});
