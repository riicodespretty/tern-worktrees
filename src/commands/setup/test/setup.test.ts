import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { contract, useHome } from "@test/harness/repo.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { run as setup } from "@/commands/setup/setup.ts";

const race = vi.hoisted(() => {
  const before = new Map<string, () => void>();

  const fire = (call: string) => {
    const effect = before.get(call);
    before.delete(call);
    effect?.();
  };

  return { before, fire };
});

vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal();

  const racing = {
    accessSync: ((target, mode) => {
      race.fire("access");
      actual.accessSync(target, mode);
    }) satisfies typeof actual.accessSync,
    symlinkSync: ((target, link) => {
      race.fire("symlink");
      actual.symlinkSync(target, link);
    }) satisfies typeof actual.symlinkSync,
  };

  return { ...actual, ...racing, default: { ...actual, ...racing } };
});

const PACKAGE = realpathSync(
  path.resolve(import.meta.dirname, "..", "..", "..", "..")
);

const BIN_TARGET = path.join(PACKAGE, "bin", "tern-wt");
const SKILL_TARGET = path.join(PACKAGE, "skills", "tern-worktrees");
const OTHER = "/elsewhere/tern-wt";

const place = (link: string, make: (at: string) => void) => {
  mkdirSync(path.dirname(link), { recursive: true });
  rmSync(link, { force: true, recursive: true });
  make(link);
};

const linkTo = (target: string) => (at: string) => {
  symlinkSync(target, at);
};

const fileAt = (at: string) => {
  writeFileSync(at, "mine");
};

const folderAt = (at: string) => {
  mkdirSync(at);
};

const content = (link: string) =>
  lstatSync(link).isSymbolicLink()
    ? readlinkSync(link)
    : readFileSync(link, "utf-8");

const conflict = async (blocked: string, reason: string) => {
  const failure = Promise.resolve([]).then(setup);

  await expect(failure).rejects.toMatchObject({
    code: "path_conflict",
    extra: { path: blocked },
  });
  await expect(failure).rejects.toThrow(`${blocked} ${reason}`);
};

describe(setup, () => {
  const user = useHome();
  const binLink = () => path.join(user.home, ".local", "bin", "tern-wt");

  const skillLink = () =>
    path.join(user.home, ".agents", "skills", "tern-worktrees");

  const oldLink = () =>
    path.join(user.home, ".omp", "agent", "skills", "tern-worktrees");

  const links = (bin: string, skill = bin) => [
    { action: bin, path: binLink(), target: BIN_TARGET },
    { action: skill, path: skillLink(), target: SKILL_TARGET },
  ];

  const skillFolder = (name: string, withSkill: boolean) => {
    const dir = path.join(user.home, name, "tern-worktrees");
    mkdirSync(dir, { recursive: true });

    if (withSkill) {
      writeFileSync(path.join(dir, "SKILL.md"), "");
    }

    return dir;
  };

  it("makes both links, then keeps them, and replaces a link to another target", async () => {
    await expect(user.cli("setup")).resolves.toMatchObject({
      json: { links: links("created") },
    });

    race.before.set("symlink", () => {
      throw new Error("setup made a link that it keeps");
    });

    await expect(user.cli("setup")).resolves.toMatchObject({
      json: { links: links("kept") },
    });

    race.before.clear();
    place(binLink(), linkTo(OTHER));
    place(skillLink(), linkTo(OTHER));

    await expect(user.cli("setup")).resolves.toMatchObject({
      json: { links: links("replaced") },
    });
    expect([readlinkSync(binLink()), readlinkSync(skillLink())]).toStrictEqual([
      BIN_TARGET,
      SKILL_TARGET,
    ]);
  });

  it.each([
    [false, "access"],
    [true, "access"],
    [false, "symlink"],
    [true, "symlink"],
  ])(
    "keeps the CLI link when a second setup links it first, with a link before %s, at %s",
    async (linkedBefore, call) => {
      if (linkedBefore) {
        place(binLink(), linkTo(OTHER));
      }

      race.before.set(call, () => {
        place(binLink(), linkTo(BIN_TARGET));
      });

      await expect(user.cli("setup")).resolves.toMatchObject({
        json: { links: links("kept", "created") },
      });
    }
  );

  it.each([
    [
      "a file replaces a link after the check",
      true,
      "access",
      fileAt,
      "exists and is not a symbolic link",
      "mine",
    ],
    [
      "a file appears after the check",
      false,
      "access",
      fileAt,
      "exists and is not a symbolic link",
      "mine",
    ],
    [
      "a file appears before the link",
      false,
      "symlink",
      fileAt,
      "cannot be used: Error: EEXIST",
      "mine",
    ],
    [
      "a link to another target appears before the link",
      false,
      "symlink",
      linkTo(OTHER),
      "cannot be used: Error: EEXIST",
      OTHER,
    ],
  ])(
    "refuses when %s, and leaves it",
    async (_name, linkedBefore, call, occupy, reason, left) => {
      if (linkedBefore) {
        place(binLink(), linkTo(OTHER));
      }

      race.before.set(call, () => {
        place(binLink(), occupy);
      });
      await conflict(binLink(), reason);

      expect([content(binLink()), existsSync(skillLink())]).toStrictEqual([
        left,
        false,
      ]);
    }
  );

  it("refuses with the error of the link for a different cause", async () => {
    race.before.set("symlink", () => {
      chmodSync(path.dirname(binLink()), 0o500);
    });
    await conflict(binLink(), "cannot be used: Error: EACCES");
    chmodSync(path.dirname(binLink()), 0o700);

    expect([existsSync(binLink()), existsSync(skillLink())]).toStrictEqual([
      false,
      false,
    ]);
  });

  it.each([
    ["a file at the CLI link", binLink, fileAt],
    ["a folder at the skill link", skillLink, folderAt],
  ])("refuses %s and changes nothing", async (_name, link, occupy) => {
    place(link(), occupy);
    await conflict(link(), "exists and is not a symbolic link");

    expect(
      [binLink(), skillLink()].map(
        (at) =>
          lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
      )
    ).toStrictEqual([false, false]);
  });

  it.each([
    [
      "a dangling link at ~/.agents",
      ".agents",
      (at: string) => {
        symlinkSync(`${at}-missing`, at);
      },
      "cannot be used: Error: ENOENT",
    ],
    [
      "a link loop at ~/.agents",
      ".agents",
      (at: string) => {
        symlinkSync(at, at);
      },
      "cannot be used: Error: ELOOP",
    ],
    [
      "a file at ~/.agents/skills",
      ".agents/skills",
      fileAt,
      "is not a directory",
    ],
    [
      "a read-only ~/.local/bin",
      ".local/bin",
      (at: string) => {
        mkdirSync(at);
        chmodSync(at, 0o500);
      },
      "cannot be used: Error: EACCES",
    ],
  ])(
    "refuses %s before it changes anything",
    async (_name, blocked, occupy, reason) => {
      const at = path.join(user.home, blocked);
      place(at, occupy);
      await conflict(at, reason);

      expect([existsSync(binLink()), existsSync(skillLink())]).toStrictEqual([
        false,
        false,
      ]);
    }
  );

  it("keeps both links when their folders are read-only, and links through a folder link", async () => {
    const real = path.join(user.home, "real-agents");
    mkdirSync(real);
    symlinkSync(real, path.join(user.home, ".agents"));
    await user.cli("setup");

    expect(readlinkSync(path.join(real, "skills", "tern-worktrees"))).toBe(
      SKILL_TARGET
    );

    chmodSync(path.dirname(binLink()), 0o500);
    chmodSync(path.join(real, "skills"), 0o500);
    const second = await user.cli("setup");
    chmodSync(path.dirname(binLink()), 0o700);
    chmodSync(path.join(real, "skills"), 0o700);

    expect(second.json).toStrictEqual({ links: links("kept") });
  });

  it.each([
    ["a link to a tern-worktrees skill", true],
    ["a dangling link to a tern-worktrees folder", false],
  ])(
    "reports %s at the old path, keeps it, and removes it with the flag",
    async (_name, onDisk) => {
      const oldTarget = onDisk
        ? skillFolder("old", true)
        : path.join(user.home, "gone", "tern-worktrees");

      place(oldLink(), linkTo(oldTarget));

      const vars = {
        oldTarget,
        binLink: binLink(),
        binTarget: BIN_TARGET,
        oldLink: oldLink(),
        skillLink: skillLink(),
        skillTarget: SKILL_TARGET,
      };

      const first = await user.cli("setup");
      rmSync(binLink());
      rmSync(skillLink());
      const removal = await user.cli("setup", "--remove-old-skill-link");

      expect([first.json, removal.json]).toStrictEqual([
        contract("setup-old-skill-link", vars),
        contract("setup-old-skill-link-removed", vars),
      ]);
      expect([existsSync(oldTarget), existsSync(oldLink())]).toStrictEqual([
        onDisk,
        false,
      ]);
      await expect(
        user.cli("setup", "--remove-old-skill-link")
      ).resolves.toMatchObject({
        json: { links: links("kept") },
      });
    }
  );

  it.each([
    ["a folder", () => folderAt],
    [
      "a link to a tern-worktrees folder without SKILL.md",
      () => linkTo(skillFolder("bare", false)),
    ],
    [
      "a link to a skill folder with another name",
      () => linkTo(path.dirname(skillFolder("x", true))),
    ],
    [
      "a dangling link to another name",
      () => linkTo(path.join(user.home, "gone-x")),
    ],
  ])("does not report %s at the old path", async (_name, occupy) => {
    place(oldLink(), occupy());

    const { json } = await user.cli("setup", "--remove-old-skill-link");

    expect(json).toStrictEqual({ links: links("created") });
    expect(
      existsSync(oldLink()) || lstatSync(oldLink()).isSymbolicLink()
    ).toBeTruthy();
  });

  it.each([
    ["~/.omp/agent/skills links to ~/.agents/skills", false],
    ["~/.agents/skills links to ~/.omp/agent/skills", true],
  ])("reports no old link when %s", async (_name, reverse) => {
    const [from, to] = reverse
      ? [path.dirname(skillLink()), path.dirname(oldLink())]
      : [path.dirname(oldLink()), path.dirname(skillLink())];

    mkdirSync(to, { recursive: true });
    place(from, linkTo(to));
    place(skillLink(), linkTo(skillFolder("old", true)));

    await expect(
      user.cli("setup", "--remove-old-skill-link")
    ).resolves.toMatchObject({
      json: { links: links("created", "replaced") },
    });
    await expect(user.cli("setup")).resolves.toMatchObject({
      json: { links: links("kept") },
    });
  });
});
