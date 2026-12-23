import { readdirSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, fakeOvnfs, fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import { finishLeft, openCheckoutThen } from "@/ovnfs/checkout-place.ts";

const failing = async () => {
  await Promise.reject(new TypeError("broken step"));
};

const stepFails = async () => {
  await Promise.reject(new CliError("gh_failed", "no pr"));
};

describe(finishLeft, () => {
  const repo = useRepo("checkout");

  const left = () =>
    path.join(path.dirname(repo.root), "ovnfs", "mount", "repo-feature");

  const at = async (...args: string[]) => {
    const out = await repo.git("-C", left(), ...args);

    return out.trim();
  };

  const tipOf = async (ref: string) => {
    const out = await repo.git("rev-parse", ref);

    return out.trim();
  };

  const place = {
    branch: "feature",
    isNew: false,
    ownFetch: false,
    start: "main",
  };

  const steps: string[] = [];

  const step = async (dir: string) => {
    steps.push(dir);
    await repo.git("-C", dir, "switch", "-q", "-c", "stepped");
  };

  const leave = async () => {
    await repo.git("-C", left(), "switch", "-q", "--detach");
    steps.length = 0;
  };

  it("fast-forwards its own branch to the start, keeps one with own commits with a warning, and runs the step for a new name", async () => {
    await repo.git("commit", "-q", "--allow-empty", "-m", "ahead");
    await leave();

    await expect(
      finishLeft(repo.root, left(), place, step)
    ).resolves.toStrictEqual([]);
    await expect(at("rev-parse", "HEAD")).resolves.toBe(await tipOf("main"));

    await repo.git("switch", "-q", "-c", "side");
    await repo.git("commit", "-q", "--allow-empty", "-m", "own");
    await repo.git("switch", "-q", "main");
    await repo.git("-C", left(), "fetch", "-q", repo.root, "side");
    await repo.git("-C", left(), "reset", "-q", "--hard", "FETCH_HEAD");
    const tip = await at("rev-parse", "HEAD");
    await repo.git("commit", "-q", "--allow-empty", "-m", "apart");
    await leave();

    await expect(
      finishLeft(repo.root, left(), place, step)
    ).resolves.toStrictEqual([
      `branch feature not moved to main: its tip ${tip} has commits that main does not hold`,
    ]);

    await leave();
    await finishLeft(repo.root, left(), { ...place, isNew: true }, step);

    await expect(at("branch", "--list", "feature")).resolves.toBe("");
    expect(steps).toStrictEqual([left()]);
  });

  it("refuses a left checkout with a commit that only it holds, and keeps it", async () => {
    await leave();
    await repo.git("-C", left(), "commit", "-q", "--allow-empty", "-m", "own");

    await expect(
      finishLeft(repo.root, left(), place, step)
    ).rejects.toMatchObject({
      code: "dirty_worktree",
      extra: { existing: left(), hardToRebuild: [] },
    });
    expect(steps).toStrictEqual([]);
  });

  it("runs only the step for a branch with its own fetch, and for a name that the checkout lacks", async () => {
    await leave();

    await expect(
      finishLeft(repo.root, left(), { ...place, ownFetch: true }, step)
    ).resolves.toStrictEqual([]);

    await leave();
    await repo.git("-C", left(), "branch", "-D", "stepped");

    await expect(
      finishLeft(repo.root, left(), { ...place, branch: "other" }, step)
    ).resolves.toStrictEqual([]);
    expect(steps).toStrictEqual([left()]);
  });

  it("gives the git error of a failed copy of a start ref that the checkout lacks", async () => {
    await repo.git("update-ref", "refs/remotes/origin/feature", "HEAD");
    await leave();
    failGit((args) => args.includes("--no-tags"), "fetch broke");

    await expect(
      finishLeft(repo.root, left(), { ...place, start: "origin/feature" }, step)
    ).rejects.toStrictEqual(new CliError("git_failed", "fetch broke"));
  });

  it("copies a local and a remote-tracking start over a commit that only origin and the checkout hold", async () => {
    const origin = path.join(repo.home, "o.git");
    await repo.git("clone", "-q", "--bare", repo.root, origin);
    const base = await tipOf("main");

    const made = await repo.git(
      "-C",
      origin,
      "commit-tree",
      "main^{tree}",
      "-p",
      "main",
      "-m",
      "z"
    );

    await repo.git(
      "-C",
      origin,
      "update-ref",
      "refs/heads/feature",
      made.trim()
    );
    await repo.git("-C", origin, "update-ref", "refs/heads/main", made.trim());
    await leave();
    await repo.git("-C", left(), "remote", "add", "origin", origin);
    await repo.git(
      "-C",
      left(),
      "fetch",
      "-q",
      "origin",
      "main:refs/heads/main"
    );
    await finishLeft(repo.root, left(), place, step);

    await expect(at("rev-parse", "refs/heads/main")).resolves.toBe(base);

    const ref = "refs/remotes/origin/feature";
    await repo.git("update-ref", ref, "HEAD");
    await leave();
    await finishLeft(
      repo.root,
      left(),
      { ...place, start: "origin/feature" },
      step
    );

    await expect(at("rev-parse", ref)).resolves.toBe(base);
  });

  it("refuses to move a remote-tracking start ref off a commit that only the checkout holds, and names the push", async () => {
    const ref = "refs/remotes/origin/feature";
    await repo.git("update-ref", ref, "HEAD");
    await leave();
    await repo.git(
      "-C",
      left(),
      "remote",
      "add",
      "origin",
      path.join(repo.home, "none")
    );
    await repo.git("-C", left(), "commit", "-q", "--allow-empty", "-m", "only");
    const only = await at("rev-parse", "HEAD");
    await repo.git("-C", left(), "update-ref", ref, only);
    await repo.git("-C", left(), "switch", "-q", "--detach", "HEAD~");

    await expect(
      finishLeft(repo.root, left(), { ...place, start: "origin/feature" }, step)
    ).rejects.toThrow(
      new RegExp(
        `\\(non-fast-forward\\)[^]*; ${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${left()}$`,
        "u"
      )
    );

    await repo.git("-C", left(), "update-ref", ref, "HEAD");
    await repo.git("-C", left(), "branch", "-f", "feature", "HEAD");

    await expect(
      finishLeft(repo.root, left(), { ...place, start: "origin/feature" }, step)
    ).resolves.toStrictEqual([]);

    const forced = await repo.git("commit-tree", "HEAD^{tree}", "-m", "forced");
    await repo.git("update-ref", ref, forced.trim());
    await leave();
    await finishLeft(
      repo.root,
      left(),
      { ...place, start: "origin/feature" },
      step
    );

    await expect(at("rev-parse", ref)).resolves.toBe(forced.trim());
  });

  it("copies a remote-tracking start ref that the checkout lacks or that its origin writes, and stops when that copy fails", async () => {
    const ref = "refs/remotes/origin/feature";
    const start = { ...place, start: "origin/feature" };
    await repo.git("update-ref", ref, "HEAD");
    await leave();

    await expect(
      finishLeft(repo.root, left(), start, step)
    ).resolves.toStrictEqual([]);
    await expect(at("rev-parse", ref)).resolves.toBe(await tipOf(ref));

    await repo.git("-C", left(), "remote", "add", "origin", repo.root);
    await repo.git("commit", "-q", "--allow-empty", "-m", "ahead");
    await repo.git("update-ref", ref, "HEAD");
    await leave();

    await expect(
      finishLeft(repo.root, left(), start, step)
    ).resolves.toStrictEqual([]);

    await leave();
    failGit((args) => args.includes(`+${ref}:${ref}`), "fetch broke");

    await expect(
      finishLeft(repo.root, left(), start, step)
    ).rejects.toMatchObject({
      code: "git_failed",
    });
  });

  it("removes a checkout whose step fails, and keeps an error that is not a CliError when the removal fails", async () => {
    fakeOvnfs(repo, "rm");

    await expect(
      openCheckoutThen("ovnfs", repo.root, "repo-x", "main", failing)
    ).rejects.toStrictEqual(new TypeError("broken step"));

    const ovnfs = fakeOvnfs(repo);

    await expect(
      openCheckoutThen("ovnfs", repo.root, "repo-y", "main", stepFails)
    ).rejects.toStrictEqual(new CliError("gh_failed", "no pr"));
    expect(
      readdirSync(path.join(path.dirname(repo.root), "ovnfs", "mount"))
    ).not.toContain("repo-y");
    expect(ovnfs.calls.filter(([verb]) => verb === "rm")).toStrictEqual([
      ["rm", "--force", "repo-y"],
    ]);
  });

  it.each([
    [
      "its trimmed standard error",
      { status: 1, stderr: " rm broke\n" },
      "rm broke",
    ],
    ["its exit status when it prints nothing", { status: 3 }, "ovnfs exited 3"],
  ])("names %s when a removal fails", async (_name, answer, why) => {
    const { handler } = fakeOvnfs(repo);
    fakeTool("ovnfs", async (args, cwd, stdin) =>
      args[0] === "rm" ? answer : await handler(args, cwd, stdin)
    );
    const dir = path.join(path.dirname(repo.root), "ovnfs", "mount", "repo-z");

    await expect(
      openCheckoutThen("ovnfs", repo.root, "repo-z", "main", stepFails)
    ).rejects.toStrictEqual(
      new CliError(
        "gh_failed",
        `no pr; checkout repo-z not removed: ${why}; run create again to finish it, or remove ${dir}`
      )
    );
  });
});
