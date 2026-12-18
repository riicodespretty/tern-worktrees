import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { contract, REPO_DIR, useSandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { main } from "@/cli/cli.ts";
import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/config/config.ts";
import { loadConfig, TEARDOWNS } from "@/config/config.ts";

let file = "";

/**
 * The list of the `DEFAULT_KEYS` literal in `window.luau`, the hotkeys default that the window half reads at load.
 *
 * @returns The hotkey strings in the `DEFAULT_KEYS` literal of `window.luau`, or an empty list when the literal is not there.
 */
const windowDefaultKeys = (): string[] => {
  const source = readFileSync(path.join(REPO_DIR, "window.luau"), "utf-8");

  const literal =
    /^local DEFAULT_KEYS = \{(?<keys>[^}]*)\}$/mu.exec(source)?.groups?.keys ??
    "";

  return [...literal.matchAll(/"(?<key>[^"]*)"/gu)].map(
    (match) => match.groups?.key ?? ""
  );
};

/**
 * The keys of the Luau table that `name` names in `window.luau` (`POLICY` or `CHECKOUT_POLICY`): the teardown policy text that the window half shows before a teardown.
 *
 * @param name - The name of the Luau table in `window.luau` to read.
 * @returns The keys of the table in `window.luau`, or an empty list when the table is not there.
 */
const windowPolicyKeys = (name: "CHECKOUT_POLICY" | "POLICY"): string[] => {
  const source = readFileSync(path.join(REPO_DIR, "window.luau"), "utf-8");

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

  it("keeps the hotkeys default of window.luau equal to the default of the options file", () => {
    expect(windowDefaultKeys()).toStrictEqual(loadConfig().hotkeys.new);
  });

  it.each(["POLICY", "CHECKOUT_POLICY"] as const)(
    "keeps the keys of %s in window.luau equal to the teardown values of the options file",
    (name) => {
      expect(new Set(windowPolicyKeys(name))).toStrictEqual(new Set(TEARDOWNS));
    }
  );
});
