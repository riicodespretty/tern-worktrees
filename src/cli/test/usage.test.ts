import { readFileSync } from "node:fs";
import path from "node:path";

import { REPO_DIR } from "@test/sandbox.test-utils.ts";
import { describe, expect, it } from "vite-plus/test";

import { COMMAND_USAGE, overview } from "@/cli/usage.ts";

const SYNOPSIS = /^`(?<usage>tern-wt (?<name>[a-z][a-z-]*)(?: [^`]*)?)`/u;

const OVERVIEW_ROW = /^ {2}(?<name>[a-z-]+) {2,}\S/gmu;

const skillSynopses = (): Map<string, string[]> => {
  const synopses = new Map<string, string[]>();

  for (const line of readFileSync(
    path.join(REPO_DIR, "skills", "tern-worktrees", "SKILL.md"),
    "utf-8"
  ).split("\n")) {
    const groups = SYNOPSIS.exec(line)?.groups;

    if (groups) {
      const { name = "", usage = "" } = groups;
      synopses.set(name, [...(synopses.get(name) ?? []), usage]);
    }
  }

  return synopses;
};

describe("usage table", () => {
  it("keeps each usage line equal to a synopsis line of SKILL.md", () => {
    expect(Object.fromEntries(skillSynopses())).toStrictEqual(
      Object.fromEntries(
        Object.entries(COMMAND_USAGE).map(([name, { usage }]) => [
          name,
          [...usage],
        ])
      )
    );
  });

  it("lists the commands of the overview in the order of the synopses of SKILL.md", () => {
    expect(
      [...overview().matchAll(OVERVIEW_ROW)].map(({ groups }) =>
        String(groups?.name)
      )
    ).toStrictEqual([...skillSynopses().keys()]);
  });
});
