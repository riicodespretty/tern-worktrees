import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { contract, useGithubOrigin, useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  SUBMODULE_REFUSED,
  useRelocation,
} from "@/commands/create/test/relocate.fixture.ts";

describe("create: relocation of a worktree with submodules", () => {
  const repo = useRepo("relocation");

  const { create, head, ignore, outside, staging, tmp, submoduleWorktree, wt } =
    useRelocation(repo);

  const target = () => wt("feature-s");

  const relocate = async () =>
    await create("--branch", "feature/s", "--relocate");

  const read = (file: string) =>
    readFileSync(path.join(target(), file), "utf-8");

  const stagingDir = () => path.join(tmp(), staging()[0]);
  const listed = async () => await repo.git("worktree", "list", "--porcelain");

  const expectKept = async (old: string, changes: string[]) => {
    await expect(relocate()).resolves.toMatchObject({
      json: {
        error: {
          changes,
          code: "dirty_worktree",
          existing: old,
          files: changes,
          hardToRebuild: [],
          message: `${old} has work that recreating it would lose`,
        },
      },
    });
    await expect(head(old)).resolves.toBe("feature/s");
    expect(existsSync(target())).toBeFalsy();
  };

  const hook = (script: string) => {
    const hooks = path.join(repo.root, ".git", "hooks");
    mkdirSync(hooks);
    writeFileSync(path.join(hooks, "post-checkout"), `#!/bin/sh\n${script}\n`, {
      mode: 0o755,
    });
  };

  it("stops on a dirty worktree that git refuses to move, and stages nothing", async () => {
    ignore(".env");
    const old = submoduleWorktree();
    writeFileSync(path.join(old, "junk.txt"), "x\n");
    writeFileSync(path.join(old, ".env"), "SECRET=1\n");
    await expectKept(old, ["?? junk.txt"]);

    const { json } = await relocate();

    const records = await listed();

    expect({
      json,
      junk: existsSync(path.join(old, "junk.txt")),
      locked: records.includes("locked"),
      staging: staging(),
    }).toStrictEqual({
      json: contract("relocate-dirty", { worktree: old }),
      junk: true,
      locked: false,
      staging: [],
    });
  });

  it("stops on an untracked file that status.showUntrackedFiles hides", async () => {
    const old = submoduleWorktree();
    await repo.git("config", "status.showUntrackedFiles", "no");
    writeFileSync(path.join(old, "notes.txt"), "x\n");
    await expectKept(old, ["?? notes.txt"]);
    expect(existsSync(path.join(old, "notes.txt"))).toBeTruthy();
  });

  it("carries the ignored files that are hard to rebuild into the recreated worktree", async () => {
    ignore(".env*", "node_modules", "tool.sh");
    const old = submoduleWorktree();
    writeFileSync(path.join(old, ".env"), "SECRET=1\n");
    writeFileSync(path.join(old, "sub", ".env.local"), "LOCAL=1\n");
    writeFileSync(path.join(old, "tool.sh"), "#!/bin/sh\n", { mode: 0o700 });
    symlinkSync(".env", path.join(old, ".env.link"));
    mkdirSync(path.join(old, "node_modules"));
    writeFileSync(path.join(old, "node_modules", "x.js"), "x\n");

    const { json } = await relocate();

    expect({
      json,
      env: read(".env"),
      link: readlinkSync(path.join(target(), ".env.link")),
      local: read("sub/.env.local"),
      mode: statSync(path.join(target(), "tool.sh")).mode.toString(8).slice(-3),
      nodeModules: existsSync(path.join(target(), "node_modules")),
      old: existsSync(old),
      staging: staging(),
    }).toMatchObject({
      env: "SECRET=1\n",
      json: {
        carried: [".env", ".env.link", "tool.sh", "sub/.env.local"],
        status: "relocated",
        warnings: [SUBMODULE_REFUSED],
      },
      link: ".env",
      local: "LOCAL=1\n",
      mode: "700",
      nodeModules: false,
      old: false,
      staging: [],
    });
  });

  it("does not carry the files of a segment that the options file lists for the repository", async () => {
    await useGithubOrigin(repo);
    repo.config({ rebuildable: { "me/repo": ["test-results"] } });
    ignore(".env", "test-results");
    const old = submoduleWorktree();
    writeFileSync(path.join(old, ".env"), "SECRET=1\n");
    mkdirSync(path.join(old, "test-results"));
    writeFileSync(path.join(old, "test-results", "r.xml"), "<testsuite/>\n");
    await expect(relocate()).resolves.toMatchObject({
      json: { carried: [".env"], status: "relocated" },
    });
    expect(existsSync(path.join(target(), "test-results"))).toBeFalsy();
  });

  it("keeps the staged copy of a carried file that the new worktree already has", async () => {
    ignore(".env", "secrets");
    const old = submoduleWorktree();
    writeFileSync(path.join(old, ".env"), "SECRET=1\n");
    mkdirSync(path.join(old, "secrets"));
    writeFileSync(path.join(old, "secrets", "key"), "KEY\n");
    hook("echo hook > .env");

    const { json } = await relocate();

    expect({
      json,
      env: read(".env"),
      key: read("secrets/key"),
      staged: readFileSync(path.join(stagingDir(), ".env"), "utf-8"),
    }).toMatchObject({
      env: "hook\n",
      json: {
        carried: ["secrets/key"],
        status: "relocated",
        warnings: [
          SUBMODULE_REFUSED,
          `not carried: .env exists in the new worktree; the old copy stays in ${stagingDir()}`,
        ],
      },
      key: "KEY\n",
      staged: "SECRET=1\n",
    });
  });

  it("keeps the staging folder and names it when copying a file back fails", async () => {
    ignore("conf");
    const old = submoduleWorktree();
    mkdirSync(path.join(old, "conf"));
    writeFileSync(path.join(old, "conf", "key"), "KEY\n");
    hook("echo x > conf");

    const { json } = await relocate();

    expect(json).toMatchObject({
      error: { code: "git_failed", staging: stagingDir() },
    });
    expect(JSON.stringify(json)).toContain(
      `; the carried files stay in ${stagingDir()}`
    );
    expect(readFileSync(path.join(stagingDir(), "conf", "key"), "utf-8")).toBe(
      "KEY\n"
    );
  });

  it("keeps the staging folder and the error code when recreating the worktree fails", async () => {
    await useGithubOrigin(repo);
    fakeTool("gh", (args) =>
      args[1] === "view"
        ? {
            stdout: JSON.stringify({
              headRefName: "feature/x",
              isCrossRepository: true,
              number: 7,
            }),
          }
        : { status: 1, stderr: "fake gh: no fixture" }
    );
    ignore(".env");
    const old = submoduleWorktree();
    await repo.git("-C", old, "branch", "-m", "pr-7");
    writeFileSync(path.join(old, ".env"), "SECRET=1\n");

    const { json } = await create("--pr", "7", "--relocate");

    expect(json).toStrictEqual(
      contract("relocate-staging", { staging: stagingDir() })
    );
    expect(readFileSync(path.join(stagingDir(), ".env"), "utf-8")).toBe(
      "SECRET=1\n"
    );
  });

  it("stops on a submodule commit that no remote holds", async () => {
    const old = submoduleWorktree();
    const sub = path.join(old, "sub");
    await repo.git("-C", sub, "commit", "-q", "--allow-empty", "-m", "local");
    const commit = await repo.git("-C", sub, "rev-parse", "--short", "HEAD");
    await repo.git("-C", old, "commit", "-q", "-am", "bump sub");
    await expectKept(old, [`sub: unpushed ${commit.trim()}`]);
    await expect(
      repo.git("-C", sub, "rev-parse", "--short", "HEAD")
    ).resolves.toBe(commit);
  });

  it("locks a locked worktree again when it stops", async () => {
    const old = submoduleWorktree();
    await repo.git("worktree", "lock", "--reason", "on usb", old);
    writeFileSync(path.join(old, "junk.txt"), "x\n");
    await expectKept(old, ["?? junk.txt"]);
    await expect(listed()).resolves.toContain("locked on usb");
  });

  it("keeps the old worktree, its lock and the staging folder when copying a file out fails", async () => {
    ignore(".env");
    const old = submoduleWorktree();
    await repo.git("worktree", "lock", "--reason", "on usb", old);
    const env = path.join(old, ".env");
    writeFileSync(env, "SECRET=1\n", { mode: 0o000 });

    const { json } = await relocate();

    chmodSync(env, 0o600);
    expect(json).toMatchObject({
      error: { code: "git_failed", staging: stagingDir() },
    });
    expect(JSON.stringify(json)).toContain(
      `; the carried files stay in ${stagingDir()}`
    );
    await expect(head(old)).resolves.toBe("feature/s");
    const records = await listed();

    expect({
      listed: records.includes("locked on usb"),
      staging: staging().length,
      target: existsSync(target()),
    }).toStrictEqual({ listed: true, staging: 1, target: false });
  });

  it("recreates a clean worktree that git refuses to move, with its submodules", async () => {
    const old = submoduleWorktree();
    await expect(relocate()).resolves.toMatchObject({
      json: { carried: [], status: "relocated", warnings: [SUBMODULE_REFUSED] },
    });
    expect(existsSync(old)).toBeFalsy();
    await expect(head(target())).resolves.toBe("feature/s");
    expect(read("sub/README.md")).toBe("test\n");
  });

  const branchOnly = async () => {
    await repo.git("worktree", "remove", "--force", submoduleWorktree());
  };

  it("initializes the submodules of a worktree that git moves", async () => {
    await branchOnly();
    await outside("feature/s");
    await expect(relocate()).resolves.toMatchObject({
      json: { carried: [], status: "relocated", warnings: [] },
    });
    expect(read("sub/README.md")).toBe("test\n");
  });

  it("recreates through plain git in omp clone mode, so the old ignored files win over the copies of the main checkout", async () => {
    ignore(".env");
    const base = path.join(repo.home, "omp-wt");
    vi.stubEnv("TERN_WT_HOME", "");

    const omp = fakeTool("omp", () => ({
      stdout: JSON.stringify({
        "worktree.base": { value: base },
        "worktree.clone": { value: true },
      }),
    }));

    writeFileSync(path.join(repo.root, ".env"), "MAIN\n");
    const old = submoduleWorktree();
    writeFileSync(path.join(old, ".env"), "OLD\n");
    const moved = path.join(base, "repo", "feature-s");

    await expect(relocate()).resolves.toMatchObject({
      json: {
        carried: [".env"],
        path: moved,
        status: "relocated",
        warnings: [SUBMODULE_REFUSED],
      },
    });
    expect(readFileSync(path.join(moved, ".env"), "utf-8")).toBe("OLD\n");
    expect(
      omp.calls.filter(([verb, sub]) => verb === "worktree" && sub === "add")
    ).toStrictEqual([]);
  });

  it("warns when the submodule update fails and keeps the worktree", async () => {
    await branchOnly();
    await repo.git("config", "--global", "--unset", "protocol.file.allow");

    const { json } = await create("--branch", "feature/s");

    expect(json).toMatchObject({
      status: "created",
      warnings: [
        expect.stringMatching(
          /^submodule update failed: .*transport 'file' not allowed.*\S$/su
        ),
      ],
    });
    await expect(head(target())).resolves.toBe("feature/s");
    await expect(create("--branch", "feature/s")).resolves.toMatchObject({
      json: { status: "reused", warnings: [] },
    });
  });

  it("stops on a file in a submodule folder that is not initialized, and carries nothing", async () => {
    const old = submoduleWorktree();
    await repo.git("-C", old, "submodule", "deinit", "-q", "--force", "sub");
    writeFileSync(path.join(old, "sub", "notes.md"), "notes\n");
    await expect(relocate()).resolves.toMatchObject({
      json: {
        error: {
          changes: [],
          code: "dirty_worktree",
          existing: old,
          files: ["!! sub/notes.md"],
          hardToRebuild: ["sub/notes.md"],
        },
      },
    });
    expect({
      notes: existsSync(path.join(old, "sub", "notes.md")),
      staging: staging(),
      target: existsSync(target()),
    }).toStrictEqual({ notes: true, staging: [], target: false });
  });

  it("carries an ignored folder that holds a repository of its own as one folder", async () => {
    ignore("vendor-repo");
    const old = submoduleWorktree();
    await repo.git("init", "-q", path.join(old, "vendor-repo"));
    writeFileSync(path.join(old, "vendor-repo", "notes.md"), "notes\n");
    await expect(relocate()).resolves.toMatchObject({
      json: { carried: ["vendor-repo/"], status: "relocated" },
    });

    const nested = path.join(target(), "vendor-repo");

    expect({
      head: existsSync(path.join(nested, ".git", "HEAD")),
      notes: readFileSync(path.join(nested, "notes.md"), "utf-8"),
      staging: staging(),
    }).toStrictEqual({ head: true, notes: "notes\n", staging: [] });
  });
});
