import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { background, beforeGit, failGit, settle } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { TRASH_GRACE_MS } from "@/commands/remove/plan.ts";
import {
  BRANCH,
  failed,
  gitCalls,
  notMerged,
  useWorktrees,
} from "@/commands/remove/test/linked.fixture.ts";

const UUID = "0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c";
const OTHER_UUID = "5d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6";

const has = (word: string) => (args: string[]) => args.includes(word);

describe("remove: the trash folder", () => {
  const repo = useRepo("origin");

  const { add, hasBranch, listed, removed, root, trash, wt } =
    useWorktrees(repo);

  const remove = async (...args: string[]) => {
    const run = await repo.cli("remove", ...args, "--keep-tab");

    return run.json;
  };

  const state = async (dir: string) => {
    const head = await repo.git("-C", dir, "symbolic-ref", "-q", "HEAD");
    const worktrees = await repo.git("worktree", "list", "--porcelain");

    return {
      background: background(),
      branch: await hasBranch(),
      head: head.trim(),
      locked: worktrees.includes("\nlocked"),
      trash: readdirSync(trash()),
    };
  };

  const addNamed = async (name: string) => {
    await repo.git("worktree", "add", "-q", "-b", name, wt(name));

    return wt(name);
  };

  const lateCommit = (dir: string) => async () => {
    await repo.git("-C", dir, "commit", "-q", "--allow-empty", "-m", "late");
  };

  const kept = {
    background: [],
    branch: true,
    head: `refs/heads/${BRANCH}`,
    locked: false,
    trash: [],
  };

  it.each([
    ["an untracked file", "new.txt", ["?? new.txt"], []],
    ["a changed tracked file", "README.md", [" M README.md"], []],
    ["a hard-to-rebuild ignored file", ".env", [], [".env"]],
  ])(
    "refuses %s written after the facts read as the facts read does, and leaves the worktree, its branch and HEAD as they were",
    async (_name, file, changes, hardToRebuild) => {
      const dir = await add();
      mkdirSync(path.join(repo.root, ".git", "info"), { recursive: true });
      appendFileSync(path.join(repo.root, ".git", "info", "exclude"), ".env\n");
      beforeGit(has("move"), () => {
        writeFileSync(path.join(dir, file), "late work\n");
      });

      await expect(remove(dir)).resolves.toStrictEqual(
        failed(
          "dirty_worktree",
          `${dir} has work that removing it would lose`,
          {
            changes,
            hardToRebuild,
            existing: dir,
            files: [...changes, ...hardToRebuild.map((name) => `!! ${name}`)],
          }
        )
      );
      await expect(state(dir)).resolves.toStrictEqual(kept);
    }
  );

  const taking = (take: (dir: string) => void) => (dir: string) => {
    beforeGit(
      (args) => args[0] === "-C" && args[1].startsWith(trash()),
      () => {
        take(dir);
      }
    );
  };

  it.each([
    [
      "a folder takes its path",
      taking((dir) => {
        mkdirSync(path.join(dir, "mine"), { recursive: true });
      }),
      "the path exists",
      ["feature-x"],
    ],
    [
      "a file takes its path",
      taking((dir) => {
        writeFileSync(dir, "mine");
      }),
      "the path exists",
      ["feature-x"],
    ],
    [
      "the move back fails",
      () => {
        failGit(
          (args) => args.includes("move") && args.includes("--force"),
          "fatal: cannot move\n"
        );
      },
      "fatal: cannot move",
      [],
    ],
  ])(
    "keeps a commit of the detached HEAD on the branch and the moved worktree locked in the trash folder, also after a sweep, when %s",
    async (_name, arrange, stuck, taken) => {
      const dir = await add();
      beforeGit(has("move"), lateCommit(dir));
      arrange(dir);
      vi.useFakeTimers({ now: Date.now() + TRASH_GRACE_MS, toFake: ["Date"] });
      const run = await remove(dir);

      const [entry] = readdirSync(trash()).map((name) =>
        path.join(trash(), name)
      );

      await remove(await addNamed("next"));
      await settle();
      vi.useRealTimers();
      const log = await repo.git("log", "-1", "--format=%s", BRANCH);
      const worktrees = await repo.git("worktree", "list", "--porcelain");

      expect({
        run,
        log: log.trim(),
        taken: readdirSync(path.dirname(dir)),
      }).toStrictEqual({
        log: "late",
        run: failed(
          "git_failed",
          `cannot move ${entry} back to ${dir}: ${stuck}. The worktree stays at ${entry}, locked`
        ),
        taken,
      });
      expect(worktrees).toContain(
        `worktree ${entry}\nHEAD ${await repo.git("rev-parse", BRANCH).then((hash) => hash.trim())}\ndetached\nlocked tern-wt remove could not move it back to ${dir}\n`
      );
    }
  );

  it("sweeps the entry of a different run only once the grace period has passed since its move", async () => {
    await remove(await add());

    const [entry] = readdirSync(trash()).map((name) =>
      path.join(trash(), name)
    );

    await remove(await addNamed("second"));

    const sweeps = () =>
      background().filter((call) => call.join(" ").includes(`${entry}/.git`))
        .length;

    expect(sweeps()).toBe(1);

    vi.useFakeTimers({ now: Date.now() + TRASH_GRACE_MS, toFake: ["Date"] });
    await remove(await addNamed("third"));
    vi.useRealTimers();

    expect(sweeps()).toBe(2);
  });

  it.each([
    ["on the branch, before HEAD is detached", "update-ref"],
    ["on the detached HEAD, before the move", "move"],
  ])(
    "removes the worktree and keeps on the branch a commit made %s",
    async (_name, word) => {
      const dir = await add();
      beforeGit(has(word), lateCommit(dir));

      await expect(remove(dir)).resolves.toStrictEqual(
        removed({
          branchDeleted: false,
          branchKept: "not_deleted",
          warnings: [
            `branch ${BRANCH} not deleted: it moved during the teardown`,
          ],
        })
      );

      await settle();

      const log = await repo.git("log", "-1", "--format=%s", BRANCH);

      expect({
        exists: existsSync(dir),
        listed: await listed(),
        log: log.trim(),
        trash: readdirSync(trash()),
      }).toStrictEqual({
        exists: false,
        listed: [`worktree ${repo.root}`],
        log: "late",
        trash: [],
      });
    }
  );

  it("removes a worktree with only untracked dot files, also in a dry run, and leaves no trash", async () => {
    const dir = await add();

    for (const file of [
      ".DS_Store",
      ".claude/a.json",
      "src/.cache/x",
      ".dot dir/file.txt",
    ]) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), "x");
    }

    await expect(remove(dir, "--dry-run")).resolves.toStrictEqual(
      removed({ branchDeleted: false, dryRun: true })
    );
    await expect(remove(dir)).resolves.toStrictEqual(removed());

    await settle();

    expect({
      gone: existsSync(dir),
      listed: await listed(),
      trash: readdirSync(trash()),
    }).toStrictEqual({
      gone: false,
      listed: [`worktree ${repo.root}`],
      trash: [],
    });
  });

  it("removes a worktree with an untracked dot file on an unborn branch, and one whose move git refuses", async () => {
    await repo.git("worktree", "add", "-q", "--orphan", "-b", BRANCH, wt());
    writeFileSync(path.join(wt(), ".foo"), "x");

    await expect(remove(wt())).resolves.toStrictEqual(removed(notMerged()));
    expect(existsSync(wt())).toBeFalsy();

    const dir = await add("main");
    writeFileSync(path.join(dir, ".foo"), "x");
    failGit(has("move"), "fatal: different file system\n");

    await expect(remove(dir)).resolves.toStrictEqual(removed());
    expect(existsSync(dir)).toBeFalsy();
    await expect(listed()).resolves.toStrictEqual([`worktree ${repo.root}`]);
  });

  it("refuses a moved worktree with a nested worktree whose record git pruned, and keeps its file", async () => {
    const old = await add();
    const nested = path.join(".claude", "worktrees", "g");
    await repo.git("-C", old, "worktree", "add", "-q", "--detach", nested);
    writeFileSync(path.join(old, nested, "app.ts"), "work\n");
    const dir = wt("moved");
    await repo.git("worktree", "move", old, dir);
    await repo.git("worktree", "prune");
    const changes = [`?? ${nested}/`];

    await expect(remove(dir)).resolves.toStrictEqual(
      failed("dirty_worktree", `${dir} has work that removing it would lose`, {
        changes,
        existing: dir,
        files: changes,
        hardToRebuild: [],
      })
    );
    expect(existsSync(path.join(dir, nested, "app.ts"))).toBeTruthy();
  });

  it.each([
    ["alone", false, "", {}],
    [
      "with a late commit",
      true,
      "late\n",
      {
        branchDeleted: false,
        branchKept: "not_deleted",
        warnings: [
          `branch ${BRANCH} not deleted: it moved during the teardown`,
        ],
      },
    ],
  ])(
    "removes a worktree with a dot file written right before the move, %s",
    async (_name, commits, tip, over) => {
      const dir = await add();
      beforeGit(has("move"), async () => {
        writeFileSync(path.join(dir, ".late"), "x");

        if (commits) {
          await lateCommit(dir)();
        }
      });

      await expect(remove(dir)).resolves.toStrictEqual(removed(over));

      await settle();

      expect({
        branch: await repo.git(
          "for-each-ref",
          "--format=%(subject)",
          `refs/heads/${BRANCH}`
        ),
        exists: existsSync(dir),
        listed: await listed(),
        trash: readdirSync(trash()),
      }).toStrictEqual({
        branch: tip,
        exists: false,
        listed: [`worktree ${repo.root}`],
        trash: [],
      });
    }
  );

  it("keeps a stale entry that holds only an untracked dot file, also when the worktree of this run has one", async () => {
    const stale = path.join(trash(), UUID);
    await repo.git("worktree", "add", "-q", "--detach", stale);
    writeFileSync(path.join(stale, ".foo"), "x");
    const dir = await add();
    writeFileSync(path.join(dir, ".foo"), "x");

    vi.useFakeTimers({ now: Date.now() + TRASH_GRACE_MS, toFake: ["Date"] });
    await remove(dir);
    vi.useRealTimers();
    const sweeps = background().flat().join(" ").split("--git-dir").length - 1;
    await settle();

    expect({
      kept: existsSync(path.join(stale, ".foo")),
      listed: await listed(),
      swept: sweeps,
      trash: readdirSync(trash()),
    }).toStrictEqual({
      kept: true,
      listed: [repo.root, stale].map((entry) => `worktree ${entry}`),
      swept: 2,
      trash: [UUID],
    });
  });

  it.each([
    [
      "a link to a different folder",
      () => {
        const elsewhere = path.join(repo.home, "elsewhere");
        mkdirSync(path.join(elsewhere, UUID), { recursive: true });
        symlinkSync(elsewhere, trash());

        return () => readdirSync(elsewhere);
      },
      [UUID],
    ],
    [
      "a file",
      () => {
        writeFileSync(trash(), "x");

        return () => lstatSync(trash()).isFile();
      },
      true,
    ],
    [
      "a folder that cannot be read",
      () => {
        mkdirSync(path.join(trash(), UUID), { recursive: true });
        chmodSync(trash(), 0o000);

        return () => {
          chmodSync(trash(), 0o755);

          return readdirSync(trash());
        };
      },
      [UUID],
    ],
  ])(
    "removes with git worktree remove and clears nothing when the trash folder is %s",
    async (_name, arrange, untouched) => {
      mkdirSync(root(), { recursive: true });
      const look = arrange();
      const dir = await add();

      await expect(remove(dir)).resolves.toStrictEqual(removed());

      expect({
        background: background(),
        gone: existsSync(dir),
        untouched: look(),
      }).toStrictEqual({ background: [], gone: false, untouched });
    }
  );

  it("clears clean worktrees with a UUID name that a stopped run left, also of a different repository, and keeps changes and each other entry", async () => {
    const other = path.join(path.dirname(repo.root), "other");
    await repo.git("init", "-q", other);
    await repo.git("-C", other, "commit", "-q", "--allow-empty", "-m", "i");
    mkdirSync(trash(), { recursive: true });

    const [left, dirty, slug] = [UUID, OTHER_UUID, "slug"].map((name) =>
      path.join(trash(), name)
    );

    await repo.git("worktree", "add", "-q", "--detach", left);
    await repo.git("worktree", "add", "-q", "--detach", dirty);
    await repo.git("worktree", "add", "-q", "-b", "s", slug);
    writeFileSync(path.join(dirty, "mine.txt"), "x");
    const theirs = path.join(trash(), "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a");
    await repo.git("-C", other, "worktree", "add", "-q", "--detach", theirs);
    symlinkSync(wt("live"), path.join(trash(), "link"));

    vi.useFakeTimers({ now: Date.now() + TRASH_GRACE_MS, toFake: ["Date"] });
    await remove(await add());
    vi.useRealTimers();
    await settle();

    const others = await repo.git("-C", other, "worktree", "list");

    expect({
      kept: existsSync(path.join(dirty, "mine.txt")),
      listed: await listed(),
      other: others.trim().split("\n").length,
      trash: readdirSync(trash()).toSorted(),
    }).toStrictEqual({
      kept: true,
      listed: [repo.root, dirty, slug].map((dir) => `worktree ${dir}`),
      other: 1,
      trash: [OTHER_UUID, "link", "slug"],
    });
  });

  it.for([
    ["files", ["rev-parse", "HEAD"], 0],
    ["reftable", ["refs", "migrate", "--ref-format=reftable"], 1],
  ] satisfies [string, string[], number][])(
    "deletes a merged branch with no warning with the %s ref format, and asks git for the moved HEAD only when its file names a ref",
    async ([, setup, reads], { skip }) => {
      const formatted = await repo
        .git(...setup)
        .then(() => true)
        .catch(() => false);

      skip(!formatted, "git cannot use this ref format");
      const dir = await add();

      await expect(remove(dir)).resolves.toStrictEqual(removed());

      await settle();

      expect({
        branch: await hasBranch(),
        headReads: gitCalls("--verify").filter((call) =>
          call[2]?.startsWith(trash())
        ).length,
        listed: await listed(),
        moves: gitCalls("move").length,
        trash: readdirSync(trash()),
      }).toStrictEqual({
        branch: false,
        headReads: reads,
        moves: 1,
        listed: [`worktree ${repo.root}`],
        trash: [],
      });
    }
  );

  it("refuses a dry run of a locked worktree as the real run does, and --force passes it", async () => {
    const dir = await add();
    await repo.git("worktree", "lock", "--reason", "kept", dir);

    await expect(remove(dir, "--dry-run")).resolves.toStrictEqual(
      failed(
        "git_failed",
        `${dir} is locked: kept. git worktree remove refuses a locked worktree without --force`
      )
    );
    await expect(remove(dir, "--dry-run", "--force")).resolves.toStrictEqual(
      removed({ branchDeleted: false, dryRun: true })
    );
  });
});
