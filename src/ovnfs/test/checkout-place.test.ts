import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { failGit, fakeOvnfs, fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import {
  finishLeft,
  holdCheckout,
  openCheckoutThen,
} from "@/ovnfs/checkout-place.ts";

const race = vi.hoisted(() => ({
  before: (_call: string, _file: string) => null,
}));

vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal();

  const hooked = {
    linkSync: ((from, to) => {
      race.before("link", String(to));
      actual.linkSync(from, to);
    }) satisfies typeof actual.linkSync,
    // SAFETY: the wrapper passes its arguments to `readFileSync` and gives its result.
    readFileSync: ((file, options) => {
      race.before("read", String(file));

      return actual.readFileSync(file, options);
    }) as typeof actual.readFileSync,
    renameSync: ((from, to) => {
      race.before("rename", String(from));
      actual.renameSync(from, to);
    }) satisfies typeof actual.renameSync,
    rmSync: ((file, options) => {
      race.before("rm", String(file));
      actual.rmSync(file, options);
    }) satisfies typeof actual.rmSync,
  };

  return { ...actual, ...hooked, default: { ...actual, ...hooked } };
});

const onceBefore = (
  call: string,
  file: string,
  effect: () => void,
  skip = 0
) => {
  let left = skip;
  race.before = (seen, target) => {
    if (seen === call && target === file) {
      if (left === 0) {
        race.before = () => null;
        effect();
      }

      left -= 1;
    }

    return null;
  };
};

const failing = async () => {
  await Promise.reject(new TypeError("broken step"));
};

const stepFails = async () => {
  await Promise.reject(new CliError("gh_failed", "no pr"));
};

const hold = async <T>(work: () => Promise<T>) =>
  await holdCheckout("repo-b", work);

const useClock = (starts: Record<string, string>) =>
  fakeTool("ps", (args) => {
    const start = starts[args.at(-1) ?? ""];

    return start === undefined ? { status: 1 } : { stdout: `${start}\n` };
  });

const isAside = (file: string) => file.endsWith(".stale");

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
    await finishLeft(repo.root, left(), { ...place, ownFetch: true }, step);
    await leave();
    await repo.git("-C", left(), "branch", "-D", "stepped");
    await finishLeft(repo.root, left(), { ...place, branch: "other" }, step);
    expect(steps).toStrictEqual([left()]);
  });

  it("refuses to move a remote-tracking start ref off a commit that only the checkout holds, and names the push", async () => {
    const ref = "refs/remotes/origin/feature";
    await repo.git("update-ref", ref, "HEAD");
    await leave();
    await repo.git("-C", left(), "commit", "-q", "--allow-empty", "-m", "only");
    const only = await at("rev-parse", "HEAD");
    await repo.git("-C", left(), "update-ref", ref, only);
    await repo.git("-C", left(), "switch", "-q", "--detach", "HEAD~");
    await expect(
      finishLeft(repo.root, left(), { ...place, start: "origin/feature" }, step)
    ).rejects.toThrow(
      `; ${ref} of the checkout holds ${only}, which ${ref} of the main checkout does not hold: push that commit, then remove ${left()}`
    );
    await repo.git("-C", left(), "update-ref", ref, "HEAD");
    await repo.git("-C", left(), "branch", "-f", "feature", "HEAD");
    await expect(
      finishLeft(repo.root, left(), { ...place, start: "origin/feature" }, step)
    ).resolves.toStrictEqual([]);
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
    fakeOvnfs(repo);

    await expect(
      openCheckoutThen("ovnfs", repo.root, "repo-y", "main", stepFails)
    ).rejects.toStrictEqual(new CliError("gh_failed", "no pr"));
    expect(
      readdirSync(path.join(path.dirname(repo.root), "ovnfs", "mount"))
    ).not.toContain("repo-y");
  });
});

describe(holdCheckout, () => {
  const repo = useRepo("plain");
  const locks = () => path.join(repo.home, "tern-wt", "locks");
  const lock = () => path.join(locks(), "repo-b.lock");

  const write = (text: string) => {
    mkdirSync(locks(), { mode: 0o700, recursive: true });
    writeFileSync(lock(), text);
  };

  const conflict = (holder: string) =>
    new CliError(
      "path_conflict",
      `${lock()} holds the checkout repo-b for ${holder}`,
      { path: lock() }
    );

  it("refuses the checkout to a live holder, and removes its own lock when the work ends, also on a failure", async () => {
    useClock({ [process.pid]: "T", 99: "S" });

    await hold(async () => {
      expect(readFileSync(lock(), "utf-8")).toBe(`${process.pid}\nT`);
      await expect(
        hold(async () => await Promise.resolve(1))
      ).rejects.toStrictEqual(conflict(`the tern-wt process ${process.pid}`));
    });
    await expect(
      hold(async () => await Promise.reject(new Error("x")))
    ).rejects.toThrow("x");
    expect(readdirSync(locks())).toStrictEqual([]);
    write("99\nS");
    await expect(
      hold(async () => await Promise.resolve(1))
    ).rejects.toStrictEqual(conflict("the tern-wt process 99"));
    expect(readFileSync(lock(), "utf-8")).toBe("99\nS");
  });

  it("gives up and removes its draft when the lock file cannot be made", async () => {
    useClock({ [process.pid]: "T" });
    onceBefore("link", lock(), () => {
      throw Object.assign(new Error("no access"), { code: "EACCES" });
    });
    await expect(hold(async () => await Promise.resolve(1))).rejects.toThrow(
      "no access"
    );
    expect(readdirSync(locks())).toStrictEqual([]);
  });

  it("ends the work when its lock goes away before the removal, and takes a lock whose holder ps cannot read", async () => {
    const ps = useClock({ [process.pid]: "T" });
    onceBefore("rm", lock(), () => {
      rmSync(lock());
    });
    await expect(hold(async () => await Promise.resolve(1))).resolves.toBe(1);
    write("99\n");
    await expect(hold(async () => await Promise.resolve(2))).resolves.toBe(2);
    expect(ps.calls[0]).toStrictEqual([
      "-o",
      "lstart=",
      "-p",
      String(process.pid),
    ]);
  });

  it("takes a stale lock, and one that goes away while it reads or moves it", async () => {
    useClock({ 99: "S" });
    write("99\nOLD");
    await expect(hold(async () => await Promise.resolve("held"))).resolves.toBe(
      "held"
    );
    write("99\nOLD");
    onceBefore("read", lock(), () => {
      rmSync(lock());
    });
    await expect(hold(async () => await Promise.resolve(2))).resolves.toBe(2);
    write("99\nOLD");
    onceBefore("rename", lock(), () => {
      rmSync(lock());
    });
    await expect(hold(async () => await Promise.resolve(3))).resolves.toBe(3);
    expect(readdirSync(locks())).toStrictEqual([]);
  });

  it.each([
    [
      "a second create takes the stale lock first",
      "rename",
      "98\nR",
      "",
      "the tern-wt process 98",
    ],
    [
      "a third create takes the lock before the put-back",
      "rename",
      "98\nR",
      "97\nQ",
      "a different tern-wt process",
    ],
    [
      "the stale lock comes back with the same text",
      "link",
      "99\nOLD",
      "",
      "a different tern-wt process",
    ],
  ])("gives one holder when %s", async (_name, call, other, third, holder) => {
    useClock({ 98: "R", 99: "S" });
    write("99\nOLD");
    onceBefore(
      call,
      lock(),
      () => {
        writeFileSync(lock(), other);

        if (third !== "") {
          onceBefore("link", lock(), () => {
            writeFileSync(lock(), third);
          });
        }
      },
      call === "link" ? 1 : 0
    );
    await expect(
      hold(async () => await Promise.resolve(1))
    ).rejects.toStrictEqual(conflict(holder));
    expect(readFileSync(lock(), "utf-8")).toBe(third === "" ? other : third);
  });

  it("leaves a lock that a different holder wrote, and a lock that is gone, at the end of the work", async () => {
    await hold(async () => {
      writeFileSync(lock(), "98\nR");
      await Promise.resolve();
    });
    expect(readFileSync(lock(), "utf-8")).toBe("98\nR");
    rmSync(lock());
    await expect(
      hold(async () => {
        rmSync(lock());
        await Promise.resolve();
      })
    ).resolves.toBeUndefined();
  });

  it("throws the errors of the file system other than a missing or an existing lock", async () => {
    mkdirSync(lock(), { recursive: true });
    await expect(hold(async () => await Promise.resolve(1))).rejects.toThrow(
      "EISDIR"
    );
    rmSync(lock(), { recursive: true });
    await expect(
      hold(async () => {
        rmSync(lock());
        mkdirSync(lock());
        await Promise.resolve();
      })
    ).rejects.toThrow("EISDIR");
    rmSync(lock(), { recursive: true });
    useClock({ 99: "S" });
    write("99\nOLD");
    race.before = (call, file) => {
      if (call === "read" && isAside(file)) {
        race.before = () => null;
        rmSync(file);
        mkdirSync(file);
      }

      return null;
    };

    await expect(hold(async () => await Promise.resolve(1))).rejects.toThrow(
      "EISDIR"
    );
    chmodSync(locks(), 0o500);
    rmSync(lock(), { force: true });
    await expect(hold(async () => await Promise.resolve(1))).rejects.toThrow(
      "EACCES"
    );
    chmodSync(locks(), 0o700);
  });

  it.each([
    [
      "the group can write to",
      (home: string) => {
        chmodSync(home, 0o770);
      },
    ],
    [
      "is a file",
      (home: string) => {
        rmSync(home, { recursive: true });
        writeFileSync(home, "");
      },
    ],
    [
      "has a file as parent",
      (home: string) => {
        rmSync(home, { recursive: true });
        writeFileSync(`${home}-file`, "");
        vi.stubEnv("TERN_WT_HOME", path.join(`${home}-file`, "x"));
      },
    ],
  ])("refuses a tern-wt folder that %s", async (_name, spoil) => {
    const home = path.join(repo.home, "tern-wt");
    spoil(home);
    const folder = process.env.TERN_WT_HOME ?? "";
    await expect(
      hold(async () => await Promise.resolve(1))
    ).rejects.toStrictEqual(
      new CliError(
        "path_conflict",
        `${folder} is not a folder that only this user can write, so it cannot hold the checkout locks`,
        { path: folder }
      )
    );
  });

  it.skipIf(process.getuid?.() === 0)(
    "refuses a tern-wt folder of another owner",
    async () => {
      vi.stubEnv("TERN_WT_HOME", "/usr");
      await expect(
        hold(async () => await Promise.resolve(1))
      ).rejects.toMatchObject({
        code: "path_conflict",
        extra: { path: "/usr" },
      });
    }
  );

  it("makes missing folders with mode 700, follows a linked tern-wt folder, and uses ~/.tern-wt", async () => {
    const fresh = path.join(repo.home, "a", "b");
    vi.stubEnv("TERN_WT_HOME", fresh);
    await hold(async () => await Promise.resolve(1));
    expect(
      [fresh, path.join(fresh, "locks")].map((dir) =>
        statSync(dir).mode.toString(8).slice(-3)
      )
    ).toStrictEqual(["700", "700"]);
    const linked = path.join(repo.home, "linked");
    symlinkSync(fresh, linked);
    vi.stubEnv("TERN_WT_HOME", linked);
    await hold(async () => {
      expect(readdirSync(path.join(fresh, "locks"))).toContain("repo-b.lock");
      await Promise.resolve();
    });
    vi.stubEnv("TERN_WT_HOME", undefined);
    await hold(async () => await Promise.resolve(1));
    expect(
      statSync(path.join(repo.home, ".tern-wt", "locks")).isDirectory()
    ).toBeTruthy();
    vi.stubEnv("TERN_WT_HOME", path.join(repo.home, "x".repeat(300)));
    await expect(hold(async () => await Promise.resolve(1))).rejects.toThrow(
      "ENAMETOOLONG"
    );
  });
});
