import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { contract, useRepo } from "@test/harness/repo.ts";
import { fakeOvnfs, fakeTool, spawned } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

interface Override {
  branch?: string | null;
  branchDeleted?: boolean;
  branchKept?: string | null;
  dryRun?: boolean;
  warnings?: string[];
}

const NAME = "repo-feature";

const fetches = () =>
  spawned().filter((call) => call[0] === "git" && call.includes("fetch"));

const ancestors = () =>
  spawned().filter((call) => call[0] === "git" && call.includes("merge-base"));

const stepOf = ([program, ...args]: string[]) => {
  if (program === "git" && args.includes("fetch")) {
    return ["fetch"];
  }

  if (program === "git" && args.includes("merge-base")) {
    return ["merge-base"];
  }

  return program === "ovnfs" && args[0] === "rm" ? ["rm"] : [];
};

const refused = (message: string) => ({
  error: { code: "not_managed", message },
});

describe("remove of a checkout", () => {
  const repo = useRepo("checkout");
  const state = () => path.join(path.dirname(repo.home), "ovnfs");
  const checkout = (name = NAME) => path.join(state(), "mount", name);

  const remove = async (...args: string[]) => {
    const run = await repo.cli("remove", ...args, "--keep-tab");

    return run.json;
  };

  const result = (over: Override = {}) => ({
    branch: "feature",
    branchDeleted: true,
    branchKept: null,
    closedBlocks: [],
    removed: checkout(),
    repo: repo.root,
    warnings: [],
    ...over,
  });

  const hasBranch = async () => {
    const listed = await repo.git("branch", "--list", "feature");

    return listed.trim() !== "";
  };

  it("runs ovnfs rm --force <name> for a branch that only the checkout has, with one fetch and no main checkout probe", async () => {
    const ovnfs = fakeOvnfs(repo);

    await expect(remove(checkout())).resolves.toStrictEqual(result());

    expect({
      ancestors: ancestors(),
      fetches: fetches().length,
      gone: existsSync(checkout()),
      probes: spawned().filter((call) => call.includes("--show-toplevel")),
      rm: ovnfs.calls.filter(([verb]) => verb === "rm"),
    }).toStrictEqual({
      ancestors: [],
      fetches: 1,
      gone: false,
      probes: [],
      rm: [["rm", "--force", NAME]],
    });
  });

  it.each([
    ["worktree", { branchDeleted: false, branchKept: "policy" }, true, 0],
    ["worktree+branch", {}, false, 1],
  ])(
    "applies the policy %s to the branch of the main checkout that the checkout holds, with no merge check",
    async (teardown, over, kept, holdChecks) => {
      repo.config({ teardown });
      await repo.git("branch", "feature");
      fakeOvnfs(repo);

      await expect(remove(checkout())).resolves.toStrictEqual(result(over));
      await expect(hasBranch()).resolves.toBe(kept);
      expect(ancestors()).toHaveLength(holdChecks);
    }
  );

  it("with --force, fetches origin in the checkout before ovnfs rm and deletes the branch that the fetch shows merged", async () => {
    await repo.git("branch", "feature");
    await repo.git("-C", checkout(), "remote", "add", "origin", repo.root);
    const ovnfs = fakeOvnfs(repo);

    await expect(remove(checkout(), "--force")).resolves.toStrictEqual(
      result()
    );
    expect({
      fetches: fetches().map((call) => call[2]),
      order: spawned().flatMap(stepOf),
      rm: ovnfs.calls.filter(([verb]) => verb === "rm"),
    }).toStrictEqual({
      fetches: [checkout()],
      order: ["merge-base", "fetch", "merge-base", "rm"],
      rm: [["rm", "--force", NAME]],
    });
  });

  it("keeps a branch that is not merged after the one fetch of its own commits, with the fetch warning", async () => {
    await repo.git("branch", "feature");
    fakeOvnfs(repo);
    const kept = await remove(checkout());

    expect({
      fetches: fetches().length,
      mergeChecks: ancestors().length,
      kept,
    }).toStrictEqual({
      fetches: 1,
      mergeChecks: 2,
      kept: result({
        branchDeleted: false,
        branchKept: "not_merged",
        warnings: [
          "kept local branch feature: not merged",
          expect.stringMatching(/^fetch failed: fatal: 'origin' /u),
        ],
      }),
    });
  });

  it("keeps the branch that moves during the teardown", async () => {
    repo.config({ teardown: "worktree+branch" });
    await repo.git("branch", "feature");
    const { handler } = fakeOvnfs(repo);

    fakeTool("ovnfs", async (args, cwd, stdin) => {
      if (args[0] === "rm") {
        await repo.git("commit", "-q", "--allow-empty", "-m", "late");
        await repo.git("branch", "-f", "feature", "HEAD");
      }

      return await handler(args, cwd, stdin);
    });

    await expect(remove(checkout())).resolves.toStrictEqual(
      result({
        branchDeleted: false,
        branchKept: "not_deleted",
        warnings: ["branch feature not deleted: it moved during the teardown"],
      })
    );
  });

  it("keeps every branch of a checkout with a detached HEAD", async () => {
    await repo.git("branch", "feature");
    fakeOvnfs(repo);
    await repo.git("-C", checkout(), "checkout", "-q", "--detach");

    await expect(remove(checkout())).resolves.toStrictEqual(
      result({ branch: null, branchDeleted: false })
    );
    await expect(hasBranch()).resolves.toBeTruthy();
    expect(
      spawned().filter((call) => call.some((arg) => arg.includes("heads/null")))
    ).toStrictEqual([]);
  });

  it("gives the result of a dry run with no fetch and no ovnfs rm", async () => {
    const ovnfs = fakeOvnfs(repo);

    await expect(remove(checkout(), "--dry-run")).resolves.toStrictEqual(
      result({ branchDeleted: false, dryRun: true })
    );
    expect({
      fetches: fetches(),
      verbs: ovnfs.calls.map(([verb]) => verb),
    }).toStrictEqual({ fetches: [], verbs: ["ls"] });
  });

  it("removes a checkout with only an untracked dot file, also in a dry run", async () => {
    fakeOvnfs(repo);
    mkdirSync(path.join(checkout(), ".claude"));
    writeFileSync(path.join(checkout(), ".claude", "a.json"), "{}\n");

    await expect(remove(checkout(), "--dry-run")).resolves.toStrictEqual(
      result({ branchDeleted: false, dryRun: true })
    );
    await expect(remove(checkout())).resolves.toStrictEqual(result());
    expect(existsSync(checkout())).toBeFalsy();
  });

  it.each([
    ["a new file with no dot", "new.txt", "?? new.txt"],
    ["a changed tracked dot file", ".gitignore", " M .gitignore"],
  ])(
    "refuses a checkout with %s, also in a dry run",
    async (_name, file, change) => {
      fakeOvnfs(repo);
      writeFileSync(path.join(checkout(), file), "changed\n");

      const refusal = {
        error: { changes: [change], code: "dirty_worktree" },
      };

      await expect(remove(checkout(), "--dry-run")).resolves.toMatchObject(
        refusal
      );
      await expect(remove(checkout())).resolves.toMatchObject(refusal);
      expect(existsSync(checkout())).toBeTruthy();
    }
  );

  it.each([
    ["rm", true],
    ["ls", true],
  ])(
    "gives ovnfs_failed when ovnfs %s fails, and keeps the checkout",
    async (verb, kept) => {
      fakeOvnfs(repo, verb);

      await expect(remove(checkout())).resolves.toStrictEqual({
        error: { code: "ovnfs_failed", message: `fake ovnfs: ${verb} failed` },
      });
      expect(existsSync(checkout())).toBe(kept);
    }
  );

  it("refuses each folder that is not a managed checkout of a main checkout", async () => {
    const { handler } = fakeOvnfs(repo);

    const open = async (source: string, name: string) => {
      await handler(
        ["new", source, "--name", name, "--rev", "HEAD"],
        repo.root,
        ""
      );

      return checkout(name);
    };

    const other = await open(repo.root, "other-x");
    const inside = await open(path.join(repo.root, "src"), "repo-inside");
    const nested = await open(checkout(), "repo-nested");
    const gone = await open(repo.root, "repo-gone");
    const missing = path.join(repo.home, "missing");
    writeFileSync(path.join(state(), "checkouts", "repo-gone"), `${missing}\n`);
    mkdirSync(path.join(checkout(), "deep"));
    const outside = path.dirname(repo.root);

    const results = await Promise.all(
      [other, inside, nested, gone, path.join(checkout(), "deep"), outside].map(
        async (target) => await remove(target)
      )
    );

    expect(results).toStrictEqual([
      refused(`${other} is not ${path.join(state(), "mount", "repo-")}<slug>`),
      refused(
        `${inside} is a checkout of ${path.join(repo.root, "src")}, not of a main checkout`
      ),
      refused(
        `${nested} is a checkout of ${checkout()}, not of a main checkout`
      ),
      refused(`${gone} is a checkout of ${missing}, not of a main checkout`),
      refused(
        `${path.join(checkout(), "deep")} is not the top directory of the checkout ${checkout()}`
      ),
      refused(
        `${outside} is not under ${path.join(repo.home, "tern-wt", "worktrees")}`
      ),
    ]);
  });

  const worktree = () => checkout("repo-feature-x");

  const open = async () => {
    const { handler } = fakeOvnfs(repo);
    const args = ["new", repo.root, "--name", "repo-feature-x", "--rev"];
    await handler([...args, "HEAD"], repo.root, "");
    await repo.git("-C", worktree(), "switch", "-q", "-c", "feature/x");
  };

  describe("with the contract fixtures of a checkout of feature/x", () => {
    it("gives remove-checkout-gone for a branch that only the checkout has, with its idle block closed", async () => {
      await open();

      const tab = { blocks: [{ cwd: worktree(), id: 2 }], id: 10 };
      const ls = { sessions: [{ id: 1, name: "s", tabs: [tab] }] };
      const shell = { argv: ["zsh"], cwd: null, name: "zsh", pid: 30 };
      const process2 = { child: shell, foreground: null };

      fakeTool("tern", ([verb]) => {
        if (verb === "ls") {
          return { stdout: JSON.stringify(ls) };
        }

        return verb === "process" ? { stdout: JSON.stringify(process2) } : {};
      });
      fakeTool("pgrep", () => ({ status: 1 }));

      const { json } = await repo.cli("remove", worktree());

      expect(json).toStrictEqual(
        contract("remove-checkout-gone", {
          repo: repo.root,
          worktree: worktree(),
        })
      );
    });

    it("gives remove-checkout-not-held when the main checkout has commits on the branch that the checkout lacks", async () => {
      await open();
      await repo.git("commit", "-q", "--allow-empty", "-m", "main only");
      await repo.git("branch", "feature/x", "HEAD");

      await expect(remove(worktree())).resolves.toStrictEqual(
        contract("remove-checkout-not-held", {
          repo: repo.root,
          worktree: worktree(),
        })
      );
    });

    it("gives remove-checkout-dirty for a commit that only the checkout holds, also in a dry run with no fetch, and --force removes it", async () => {
      await open();
      await repo.git(
        "-C",
        worktree(),
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x"
      );

      const commit = await repo.git(
        "-C",
        worktree(),
        "rev-parse",
        "--short",
        "HEAD"
      );

      const refusal = contract("remove-checkout-dirty", {
        commit: commit.trim(),
        worktree: worktree(),
      });

      await expect(remove(worktree(), "--dry-run")).resolves.toStrictEqual(
        refusal
      );
      expect(fetches()).toStrictEqual([]);
      await expect(remove(worktree())).resolves.toStrictEqual(refusal);
      await expect(remove(worktree(), "--force")).resolves.toMatchObject({
        branchDeleted: true,
        removed: worktree(),
      });
    });
  });

  it("starts no ovnfs process when the options file says linked", async () => {
    repo.config({ checkout: "linked" });
    const ovnfs = fakeOvnfs(repo);

    await expect(remove(checkout())).resolves.toMatchObject({
      error: { code: "not_managed" },
    });

    rmSync(checkout(), { force: true, recursive: true });

    expect(ovnfs.calls).toStrictEqual([]);
  });
});
