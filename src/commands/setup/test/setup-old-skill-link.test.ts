import {
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { contract, tempDir } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run as setup } from "@/commands/setup/setup.ts";
import {
  binTarget,
  expectedLinks,
  isAbsent,
  setUpLinks,
  skillTarget,
} from "@/commands/setup/test/setup.test-utils.ts";

let home: string;
let binLink: string;
let skillLink: string;

/**
 * A folder named `tern-worktrees` in a new temporary folder, with a `SKILL.md` when `skill` is true.
 *
 * @param name - The name for the new temporary folder.
 * @param skill - True when the folder must get a `SKILL.md` file.
 * @returns The path of the new `tern-worktrees` folder.
 */
const skillFolder = (name: string, skill: boolean): string => {
  const folder = path.join(tempDir(name), "tern-worktrees");
  mkdirSync(folder);

  if (skill) {
    writeFileSync(path.join(folder, "SKILL.md"), "# old\n");
  }

  return folder;
};

describe(setup, () => {
  beforeEach(() => {
    ({ binLink, home, skillLink } = setUpLinks());
  });

  describe("the skill link of earlier versions", () => {
    let oldLink: string;

    beforeEach(() => {
      oldLink = path.join(home, ".omp", "agent", "skills", "tern-worktrees");
      mkdirSync(path.dirname(oldLink), { recursive: true });
    });

    it("reports a link to a tern-worktrees skill and keeps it", async () => {
      const oldTarget = skillFolder("old", true);
      symlinkSync(oldTarget, oldLink);
      await expect(cliJson(["setup"])).resolves.toStrictEqual(
        contract("setup-old-skill-link", {
          binLink,
          binTarget,
          oldLink,
          oldTarget,
          skillLink,
          skillTarget,
        })
      );
      expect(readlinkSync(oldLink)).toBe(oldTarget);
    });

    it("reports a dangling link whose target is a folder named tern-worktrees", () => {
      const oldTarget = path.join(home, "gone", "tern-worktrees");
      symlinkSync(oldTarget, oldLink);
      expect(setup([])).toStrictEqual({
        links: expectedLinks("created"),
        oldSkillLink: { action: "kept", path: oldLink, target: oldTarget },
      });
    });

    const readOldLink = (): string => readlinkSync(oldLink);

    const NOT_OLD_LINKS: [string, () => void, () => string][] = [
      [
        "a real folder",
        (): void => {
          mkdirSync(oldLink);
          writeFileSync(path.join(oldLink, "SKILL.md"), "# mine\n");
        },
        (): string => readFileSync(path.join(oldLink, "SKILL.md"), "utf-8"),
      ],
      [
        "a link to a folder named tern-worktrees without SKILL.md",
        (): void => {
          symlinkSync(skillFolder("empty", false), oldLink);
        },
        readOldLink,
      ],
      [
        "a link to a skill folder with another name",
        (): void => {
          const other = tempDir("other-skill");
          writeFileSync(path.join(other, "SKILL.md"), "# other\n");
          symlinkSync(other, oldLink);
        },
        readOldLink,
      ],
      [
        "a dangling link to a folder with another name",
        (): void => {
          symlinkSync(path.join(home, "gone", "mine"), oldLink);
        },
        readOldLink,
      ],
    ];

    it.each(NOT_OLD_LINKS)(
      "does not report or remove %s at that path",
      (_label, make, read) => {
        make();
        const before = read();
        expect(setup(["--remove-old-skill-link"])).toStrictEqual({
          links: expectedLinks("created"),
        });
        expect(read()).toStrictEqual(before);
      }
    );

    it("removes only the link with --remove-old-skill-link, then changes nothing on a second run", async () => {
      const oldTarget = skillFolder("old", true);
      symlinkSync(oldTarget, oldLink);
      await expect(
        cliJson(["setup", "--remove-old-skill-link"])
      ).resolves.toStrictEqual(
        contract("setup-old-skill-link-removed", {
          binLink,
          binTarget,
          oldLink,
          oldTarget,
          skillLink,
          skillTarget,
        })
      );
      expect([
        isAbsent(oldLink),
        readFileSync(path.join(oldTarget, "SKILL.md"), "utf-8"),
      ]).toStrictEqual([true, "# old\n"]);
      expect(setup(["--remove-old-skill-link"])).toStrictEqual({
        links: expectedLinks("kept"),
      });
    });

    const SHARED_FOLDERS: [string, () => void][] = [
      [
        "~/.omp/agent/skills links to ~/.agents/skills",
        (): void => {
          rmSync(path.dirname(oldLink), { recursive: true });
          mkdirSync(path.dirname(skillLink), { recursive: true });
          symlinkSync(path.dirname(skillLink), path.dirname(oldLink));
        },
      ],
      [
        "~/.agents/skills links to ~/.omp/agent/skills",
        (): void => {
          mkdirSync(path.dirname(path.dirname(skillLink)));
          symlinkSync(path.dirname(oldLink), path.dirname(skillLink));
        },
      ],
    ];

    it.each(SHARED_FOLDERS)(
      "keeps the new skill link and reports no old link when %s",
      (_label, share) => {
        share();
        symlinkSync(skillFolder("old", true), skillLink);
        expect(setup(["--remove-old-skill-link"])).toStrictEqual({
          links: expectedLinks("created", "replaced"),
        });
        expect(readlinkSync(oldLink)).toBe(skillTarget);
        expect(setup(["--remove-old-skill-link"])).toStrictEqual({
          links: expectedLinks("kept"),
        });
        expect(readlinkSync(skillLink)).toBe(skillTarget);
      }
    );
  });
});
