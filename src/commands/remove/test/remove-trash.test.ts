import { execFileSync } from "node:child_process";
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
import { background, failGit, settle } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  BRANCH,
  failed,
  gitCalls,
  useWorktrees,
} from "@/commands/remove/test/linked.fixture.ts";

const UUID = "0b7c2a8e-1f3d-4c5b-9a6e-7d8f9e0a1b2c";
const OTHER_UUID = "5d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6";

const before = (word: string, action: () => void) => {
  let done = false;

  failGit((args) => {
    if (!done && args.includes(word)) {
      done = true;
      action();
    }

    return false;
  }, "");
};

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

    return {
      background: background(),
      branch: await hasBranch(),
      head: head.trim(),
      trash: readdirSync(trash()),
    };
  };

  const kept = {
    background: [],
    branch: true,
    head: `refs/heads/${BRANCH}`,
    trash: [],
  };

  it.each([
    ["an untracked file", (dir: string) => path.join(dir, "new.txt")],
    ["a changed tracked file", (dir: string) => path.join(dir, "README.md")],
  ])(
    "refuses %s written after the facts read with the text of git, and leaves the worktree, its branch and HEAD as they were",
    async (_name, file) => {
      const dir = await add();
      before("move", () => {
        writeFileSync(file(dir), "late work\n");
      });

      await expect(remove(dir)).resolves.toStrictEqual(
        failed(
          "git_failed",
          `fatal: '${dir}' contains modified or untracked files, use --force to delete it`
        )
      );

      expect({
        file: existsSync(file(dir)),
        state: await state(dir),
      }).toStrictEqual({ file: true, state: kept });
    }
  );

  it("refuses a hard-to-rebuild ignored file written after the facts read with dirty_worktree", async () => {
    const dir = await add();
    mkdirSync(path.join(repo.root, ".git", "info"), { recursive: true });
    appendFileSync(path.join(repo.root, ".git", "info", "exclude"), ".env\n");
    before("move", () => {
      writeFileSync(path.join(dir, ".env"), "KEY=1\n");
    });

    await expect(remove(dir)).resolves.toMatchObject(
      failed("dirty_worktree", `${dir} has work that removing it would lose`, {
        hardToRebuild: [".env"],
      })
    );

    expect({
      file: existsSync(path.join(dir, ".env")),
      state: await state(dir),
    }).toStrictEqual({ file: true, state: kept });
  });

  it("removes the worktree and keeps the branch when a commit lands after the facts read", async () => {
    const dir = await add();
    before("update-ref", () => {
      execFileSync("/usr/bin/git", [
        "-C",
        dir,
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "late",
      ]);
    });

    await expect(remove(dir)).resolves.toStrictEqual(
      removed({
        branchDeleted: false,
        branchKept: "not_deleted",
        warnings: [
          `branch ${BRANCH} not deleted: it moved during the teardown`,
        ],
      })
    );

    const log = await repo.git("log", "-1", "--format=%s", BRANCH);

    expect({ gone: existsSync(dir), log: log.trim() }).toStrictEqual({
      gone: false,
      log: "late",
    });
  });

  it("puts on the branch a commit that lands on the detached HEAD before the move, removes the worktree, and keeps the branch", async () => {
    const dir = await add();
    before("move", () => {
      execFileSync("/usr/bin/git", [
        "-C",
        dir,
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "late",
      ]);
    });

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

    await remove(await add());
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
