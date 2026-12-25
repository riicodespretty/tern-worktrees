import {
  appendFileSync,
  mkdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { describe, expect, it } from "vite-plus/test";

import { ternWtHome } from "@/config/paths/paths.ts";
import { relocate } from "@/worktree/relocate.ts";
import { guardCheckoutToFinish, readWork } from "@/worktree/work-to-lose.ts";

const MODE_SPAN = 0o1000;
const OCTAL = 8;

const write = (dir: string, file: string) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), "x\n");
};

describe("untracked dot files in a worktree", () => {
  const repo = useRepo("plain");

  const read = async () => {
    const { blocking, changes, untrackedDots } = await readWork(
      repo.root,
      "linked",
      repo.home,
      []
    );

    return { blocking, changes, untrackedDots };
  };

  const commit = async (file: string) => {
    write(repo.root, file);
    await repo.git("add", "--", file);
    await repo.git("commit", "-q", "-m", file);
  };

  const nestedAt = async (dir: string) => {
    await repo.git("init", "-q", dir);
    await repo.git("-C", dir, "commit", "-q", "--allow-empty", "-m", "own");
  };

  it.each([
    [".DS_Store"],
    [".claude/a.json"],
    [".dot dir/file.txt"],
    [".café/x"],
    ["src/.cache/x"],
    ["a b/.tmp"],
  ])("does not stop the teardown of either type on %s", async (file) => {
    write(repo.root, file);
    const left = { blocking: [], changes: [], untrackedDots: true };

    await expect(read()).resolves.toStrictEqual(left);
    await expect(
      readWork(repo.root, "checkout", repo.root, [], "offline")
    ).resolves.toMatchObject(left);
  });

  it("does not stop the teardown of either type on a dot symbolic link and a new file in a tracked dot folder", async () => {
    await commit(".github/workflows/ci.yml");
    const left = { blocking: [], changes: [], untrackedDots: true };

    write(repo.root, ".github/workflows/new.yml");
    symlinkSync("README.md", path.join(repo.root, ".link"));

    await expect(read()).resolves.toStrictEqual(left);
    await expect(
      readWork(repo.root, "checkout", repo.root, [], "offline")
    ).resolves.toMatchObject(left);
  });

  const COUNTED: [string, () => Promise<void> | void, string][] = [
    [
      "a modified tracked dot file",
      () => {
        write(repo.root, ".gitignore");
      },
      " M .gitignore",
    ],
    [
      "a staged new dot file",
      async () => {
        write(repo.root, ".new");
        await repo.git("add", ".new");
      },
      "A  .new",
    ],
    [
      "a deleted tracked dot file",
      () => {
        rmSync(path.join(repo.root, ".gitignore"));
      },
      " D .gitignore",
    ],
    [
      "a new file with no dot",
      () => {
        write(repo.root, "new.txt");
      },
      "?? new.txt",
    ],
    [
      "a new file in a folder with a dot inside its name",
      () => {
        write(repo.root, "a.b/c.txt");
      },
      "?? a.b/c.txt",
    ],
    [
      "a modified tracked file whose name looks like an untracked dot entry",
      async () => {
        await commit("?? .x");
        writeFileSync(path.join(repo.root, "?? .x"), "changed\n");
      },
      ' M "?? .x"',
    ],
    [
      "a nested repository in a dot folder",
      async () => {
        await nestedAt(path.join(repo.root, ".tool-repo"));
      },
      "?? .tool-repo/",
    ],
    [
      "a nested repository whose path git quotes",
      async () => {
        await nestedAt(path.join(repo.root, ".tool repo"));
      },
      '?? ".tool repo/"',
    ],
    [
      "a linked worktree below a dot folder",
      async () => {
        const dir = path.join(repo.root, ".claude", "worktrees", "fix-a");
        await repo.git("worktree", "add", "-q", "-b", "fix-a", dir);
      },
      "?? .claude/worktrees/fix-a/",
    ],
  ];

  it.each(COUNTED)("stops a teardown on %s", async (_name, arrange, change) => {
    await arrange();

    await expect(read()).resolves.toStrictEqual({
      blocking: [],
      changes: [change],
      untrackedDots: false,
    });
  });

  const prunedAt = async (dir: string) => {
    await repo.git("worktree", "add", "-q", "--detach", dir);
    rmSync(path.join(repo.root, ".git", "worktrees"), { recursive: true });
    write(repo.root, `${dir}/app.ts`);
  };

  it.each([
    [
      "a worktree whose record git pruned",
      async () => {
        await prunedAt(".claude/worktrees/g");
      },
      "?? .claude/worktrees/g/",
    ],
    [
      "a pruned worktree with a space in its path",
      async () => {
        await prunedAt(".claude/my trees/g");
      },
      "?? .claude/my trees/g/",
    ],
    [
      "a repository in a dot folder with tracked files and a new file",
      async () => {
        await commit(".agent/tracked.md");
        await nestedAt(path.join(repo.root, ".agent"));
        write(repo.root, ".agent/new.md");
      },
      "?? .agent/",
    ],
    [
      "a bare repository",
      async () => {
        await repo.git("init", "-q", "--bare", ".store");
      },
      "?? .store/",
    ],
  ])(
    "stops the teardown of either type on %s, whose files git lists one by one",
    async (_name, arrange, change) => {
      await arrange();
      const stopped = { changes: [change], untrackedDots: true };

      await expect(read()).resolves.toMatchObject(stopped);
      await expect(
        readWork(repo.root, "checkout", repo.root, [], "offline")
      ).resolves.toMatchObject(stopped);
    }
  );

  it.each([
    ["only HEAD", ["HEAD"]],
    ["no HEAD", ["objects/a", "refs/a"]],
    ["no objects", ["HEAD", "refs/a"]],
    ["no refs", ["HEAD", "objects/a"]],
  ])(
    "does not take a dot folder with %s for a bare repository",
    async (_name, files) => {
      for (const file of files) {
        write(repo.root, `.store/${file}`);
      }

      await expect(read()).resolves.toStrictEqual({
        blocking: [],
        changes: [],
        untrackedDots: true,
      });
    }
  );

  it("stops a teardown on an ignored .env, and only lists the entries that count beside an untracked dot file", async () => {
    const info = path.join(repo.root, ".git", "info");
    mkdirSync(info, { recursive: true });
    appendFileSync(path.join(info, "exclude"), ".env\n");

    for (const file of [".env", ".foo", "new.txt"]) {
      write(repo.root, file);
    }

    await expect(read()).resolves.toStrictEqual({
      blocking: [".env"],
      changes: ["?? new.txt"],
      untrackedDots: true,
    });
  });
});

describe("work to lose in a worktree with a submodule", () => {
  const repo = useRepo("submodule");
  const sub = () => path.join(repo.root, "sub");

  const clean = {
    blocking: [],
    carried: [],
    changes: [],
    fetchWarning: null,
    untrackedDots: false,
  };

  it("does not count the commits of a submodule that the main checkout records, and carries no ignored file for a teardown", async () => {
    writeFileSync(path.join(repo.root, "debug.log"), "x\n");
    await repo.git("-C", sub(), "commit", "-q", "--allow-empty", "-m", "s2");
    await repo.git("add", "sub");
    await repo.git("commit", "-q", "-m", "bump");

    await expect(
      readWork(repo.root, "linked", repo.root, [])
    ).resolves.toStrictEqual({ ...clean, links: ["sub"] });
  });

  it("counts each commit of a branch named null in a submodule that the main checkout does not record", async () => {
    await repo.git("-C", sub(), "switch", "-q", "-c", "null");
    await repo.git("-C", sub(), "commit", "-q", "--allow-empty", "-m", "n");
    await repo.git("-C", sub(), "switch", "-q", "-");
    const own = await repo.git("-C", sub(), "rev-parse", "--short", "null");
    const main = path.join(repo.home, "main");
    await repo.git("init", "-q", main);
    await repo.git("-C", main, "commit", "-q", "--allow-empty", "-m", "m");

    await expect(
      readWork(repo.root, "linked", main, [])
    ).resolves.toStrictEqual({
      ...clean,
      changes: [`sub: unpushed ${own.trim()}`],
      links: ["sub"],
    });
  });

  it("counts a changed file and a commit that only the submodule holds, and the moved submodule", async () => {
    writeFileSync(path.join(sub(), "new.txt"), "new");
    await repo.git("-C", sub(), "commit", "-q", "--allow-empty", "-m", "mine");
    const own = await repo.git("-C", sub(), "rev-parse", "--short", "HEAD");

    await expect(
      readWork(repo.root, "linked", repo.root, [])
    ).resolves.toStrictEqual({
      ...clean,
      changes: [" M sub", "sub: ?? new.txt", `sub: unpushed ${own.trim()}`],
      links: ["sub"],
    });
  });

  const read = async () => await readWork(repo.root, "linked", repo.root, []);

  it("does not count a new dot file in a submodule for a teardown, and counts each other change there", async () => {
    write(sub(), ".cache/x");

    await expect(read()).resolves.toStrictEqual({ ...clean, links: ["sub"] });

    write(sub(), "new.txt");

    await expect(read()).resolves.toStrictEqual({
      ...clean,
      changes: ["sub: ?? new.txt"],
      links: ["sub"],
    });

    write(sub(), "lib.txt");

    await expect(read()).resolves.toStrictEqual({
      ...clean,
      changes: [" M sub", "sub:  M lib.txt", "sub: ?? new.txt"],
      links: ["sub"],
    });
  });

  it("counts a bare repository in a dot folder of a submodule for a teardown", async () => {
    await repo.git("init", "-q", "--bare", path.join(sub(), ".store"));

    await expect(read()).resolves.toStrictEqual({
      ...clean,
      changes: ["sub: ?? .store/"],
      links: ["sub"],
    });
  });

  it("counts new dot files of the worktree and of a submodule for relocate", async () => {
    write(repo.root, ".foo");
    write(sub(), ".foo");

    await expect(
      readWork(repo.root, "recreating", repo.root, [])
    ).resolves.toStrictEqual({
      ...clean,
      changes: ["?? .foo", "sub: ?? .foo"],
      links: ["sub"],
    });
  });

  it.each([
    ["the checkout", () => repo.root, "?? .foo"],
    ["a submodule alone", sub, "sub: ?? .foo"],
  ])(
    "refuses to finish a checkout with a new dot file in %s",
    async (_name, dir, change) => {
      write(dir(), ".foo");

      await expect(
        guardCheckoutToFinish(repo.root, repo.root)
      ).rejects.toMatchObject({
        code: "dirty_worktree",
        extra: { changes: [change] },
      });
    }
  );

  it("reads no submodule with the top scope", async () => {
    await expect(
      readWork(repo.root, "linked", repo.root, [], "top")
    ).resolves.toStrictEqual({ ...clean, links: [] });
  });

  it("refuses to finish a checkout with a change, with the operation in the message", async () => {
    writeFileSync(path.join(repo.root, "new.txt"), "x\n");

    await expect(
      guardCheckoutToFinish(repo.root, repo.root)
    ).rejects.toMatchObject({
      code: "dirty_worktree",
      message: `${repo.root} has work that finishing it would lose`,
    });
  });
});

describe(relocate, () => {
  const repo = useRepo("plain");

  it("makes a missing tern-wt folder with mode 700 when it moves a worktree into it", async () => {
    const existing = path.join(repo.home, "elsewhere", "feat");
    await repo.git("worktree", "add", "-q", "-b", "feat", existing);
    rmSync(ternWtHome(), { force: true, recursive: true });
    const target = path.join(ternWtHome(), "worktrees", "repo", "feat");

    const worktree = {
      branch: "feat",
      head: "",
      locked: null,
      main: false,
      path: existing,
      prunable: false,
    };

    await expect(
      relocate(
        { rebuildable: [], root: repo.root },
        { branch: "feat", path: target },
        worktree,
        async () => {}
      )
    ).resolves.toStrictEqual({ carried: [], warnings: [] });
    expect((statSync(ternWtHome()).mode % MODE_SPAN).toString(OCTAL)).toBe(
      "700"
    );
  });
});
