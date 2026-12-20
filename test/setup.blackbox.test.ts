import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  failed,
  runCli,
  succeeded,
  useCliSandbox,
} from "@test/blackbox.test-utils.ts";
import {
  REPO_DIR,
  contract,
  tempDir,
  ternLog,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

const PKG = realpathSync(REPO_DIR);
const binTarget = path.join(PKG, "bin", "tern-wt");
const skillTarget = path.join(PKG, "skills", "tern-worktrees");

let home: string;
let binLink: string;
let skillLink: string;
let oldLink: string;

const isAbsent = (target: string) =>
  lstatSync(target, { throwIfNoEntry: false }) === undefined;

const linkState = (link: string) => ({
  ino: lstatSync(link).ino,
  target: readlinkSync(link),
});

const links = (binAction: string, skillAction: string) => [
  { action: binAction, path: binLink, target: binTarget },
  { action: skillAction, path: skillLink, target: skillTarget },
];

const linkVars = () => ({ binLink, binTarget, skillLink, skillTarget });

const oldSkillFolder = (name: string) => {
  const folder = path.join(tempDir("old-skill"), name);
  mkdirSync(folder);
  writeFileSync(path.join(folder, "SKILL.md"), "# old\n");
  mkdirSync(path.dirname(oldLink), { recursive: true });
  symlinkSync(folder, oldLink);

  return folder;
};

describe("tern-wt setup", () => {
  beforeEach(() => {
    ({ home } = useCliSandbox());
    binLink = path.join(home, ".local", "bin", "tern-wt");
    skillLink = path.join(home, ".agents", "skills", "tern-worktrees");
    oldLink = path.join(home, ".omp", "agent", "skills", "tern-worktrees");
  });

  it("creates the 2 links and their parent folders on the first run, and runs no tern", async () => {
    await expect(runCli(["setup"])).resolves.toStrictEqual(
      succeeded(contract("setup", linkVars()))
    );
    expect([readlinkSync(binLink), readlinkSync(skillLink)]).toStrictEqual([
      binTarget,
      skillTarget,
    ]);
    expect(ternLog()).toStrictEqual([]);
  });

  it("keeps the 2 links on a second run and changes nothing", async () => {
    await runCli(["setup"]);
    const before = [linkState(binLink), linkState(skillLink)];
    await expect(runCli(["setup"])).resolves.toStrictEqual(
      succeeded({ links: links("kept", "kept") })
    );
    expect([linkState(binLink), linkState(skillLink)]).toStrictEqual(before);
  });

  it("replaces a link to a different target", async () => {
    mkdirSync(path.dirname(binLink), { recursive: true });
    symlinkSync("/elsewhere/tern-wt", binLink);
    await expect(runCli(["setup"])).resolves.toStrictEqual(
      succeeded({ links: links("replaced", "created") })
    );
    expect(readlinkSync(binLink)).toBe(binTarget);
  });

  it.each([
    [
      "a file",
      (link: string) => {
        writeFileSync(link, "mine");
      },
    ],
    [
      "a folder",
      (link: string) => {
        mkdirSync(link);
      },
    ],
  ])(
    "fails with path_conflict for %s at a link path and changes nothing",
    async (_label, make) => {
      mkdirSync(path.dirname(binLink), { recursive: true });
      make(binLink);
      await expect(runCli(["setup"])).resolves.toStrictEqual(
        failed(
          "path_conflict",
          `${binLink} exists and is not a symbolic link`,
          { path: binLink }
        )
      );
      expect([
        lstatSync(binLink).isSymbolicLink(),
        isAbsent(skillLink),
      ]).toStrictEqual([false, true]);
    }
  );

  it("fails with path_conflict for a parent that is a file and changes nothing", async () => {
    const parent = path.join(home, ".local");
    writeFileSync(parent, "mine");
    await expect(runCli(["setup"])).resolves.toStrictEqual(
      failed("path_conflict", `${parent} is not a directory`, { path: parent })
    );
    expect([statSync(parent).isFile(), isAbsent(skillLink)]).toStrictEqual([
      true,
      true,
    ]);
  });

  it("fails with path_conflict for a read-only parent and changes nothing", async () => {
    const parent = path.dirname(binLink);
    mkdirSync(parent, { recursive: true });
    chmodSync(parent, 0o500);

    try {
      const { json, rest, status, stderr } = await runCli(["setup"]);
      const text = stderr.trimEnd();
      expect({ json, rest, status }).toStrictEqual({
        json: { error: { code: "path_conflict", message: text, path: parent } },
        rest: [""],
        status: 1,
      });
      expect(text.startsWith(`${parent} cannot be used: `)).toBeTruthy();
      expect([isAbsent(binLink), isAbsent(skillLink)]).toStrictEqual([
        true,
        true,
      ]);
    } finally {
      chmodSync(parent, 0o700);
    }
  });

  it("reports a link of earlier versions to a tern-worktrees skill folder as kept", async () => {
    const oldTarget = oldSkillFolder("tern-worktrees");
    await expect(runCli(["setup"])).resolves.toStrictEqual(
      succeeded(
        contract("setup-old-skill-link", { ...linkVars(), oldLink, oldTarget })
      )
    );
    expect(readlinkSync(oldLink)).toBe(oldTarget);
  });

  it("removes the link of earlier versions and not its target with --remove-old-skill-link", async () => {
    const oldTarget = oldSkillFolder("tern-worktrees");
    await expect(
      runCli(["setup", "--remove-old-skill-link"])
    ).resolves.toStrictEqual(
      succeeded(
        contract("setup-old-skill-link-removed", {
          ...linkVars(),
          oldLink,
          oldTarget,
        })
      )
    );
    expect([
      isAbsent(oldLink),
      existsSync(path.join(oldTarget, "SKILL.md")),
    ]).toStrictEqual([true, true]);
  });

  it("gives no oldSkillLink for a link to a skill folder with a different name", async () => {
    oldSkillFolder("other-skill");
    await expect(runCli(["setup"])).resolves.toStrictEqual(
      succeeded({ links: links("created", "created") })
    );
  });
});
