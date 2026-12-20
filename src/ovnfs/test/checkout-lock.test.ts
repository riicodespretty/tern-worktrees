import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { tempDir, useSandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { rejection } from "@/cli/test/cli.test-utils.ts";
import { CliError, run } from "@/core/proc/proc.ts";
import { holdCheckout } from "@/ovnfs/checkout-place.ts";

type FsCall = "link" | "read" | "rename" | "rm";

const race = vi.hoisted(() => ({
  before: (_call: string, _path: string) => {},
}));

vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal();

  const racing = {
    linkSync: ((existing, target) => {
      race.before("link", String(target));
      actual.linkSync(existing, target);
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

  return { ...actual, ...racing, default: { ...actual, ...racing } };
});

const holdRacing = async <T>(
  name: string,
  work: (name: string) => Promise<T>
) => await holdCheckout(name, work);

const holderText = async (pid: number) => {
  const ps = await run(["ps", "-o", "lstart=", "-p", String(pid)]);

  return `${pid}\n${ps.stdout.trim()}`;
};

const onceBefore = (call: FsCall, file: string, effect: () => void) => {
  race.before = (seen, target) => {
    if (seen === call && target === file) {
      race.before = () => {};

      effect();
    }
  };
};

const failingStep = async () => {
  await Promise.reject(
    new CliError("gh_failed", "no pull request", { path: "/p" })
  );
};

const lockFolder = () => path.join(process.env.TERN_WT_HOME ?? "", "locks");

const lockOf = (name: string) => path.join(lockFolder(), `${name}.lock`);

const writeLock = (name: string, holder: string) => {
  const lock = lockOf(name);
  mkdirSync(path.dirname(lock), { mode: 0o700, recursive: true });
  writeFileSync(lock, holder);

  return lock;
};

const giving =
  <T>(value: () => T) =>
  async () =>
    await Promise.resolve(value());

describe("the lock of a checkout", () => {
  beforeEach(() => {
    useSandbox();
    race.before = () => {};
  });

  describe(holdCheckout, () => {
    it("refuses the checkout to a second holder while the first one works, and removes the lock when the work ends, also on a failure", async () => {
      const lock = lockOf("aoyama-feature-x");

      const inner = await holdRacing("aoyama-feature-x", async (name) => {
        expect(readFileSync(lock, "utf-8")).toBe(await holderText(process.pid));

        return await rejection(
          holdRacing(
            name,
            giving(() => "second")
          )
        );
      });

      expect(inner).toMatchObject({
        code: "path_conflict",
        extra: { path: lock },
        message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process ${process.pid}`,
      });
      await expect(
        holdRacing("aoyama-feature-x", failingStep)
      ).rejects.toMatchObject({ code: "gh_failed" });
      expect(readdirSync(path.dirname(lock))).toStrictEqual([]);
    });

    const ended = spawnSync(process.execPath, ["-e", ""]).pid;

    it.each([
      ["a process that ended", `${ended}\nMon Jan  1 00:00:00 2001`],
      ["a process that ended, with no start time", `${ended}\n`],
      [
        "a process id that a different process now has",
        `${process.pid}\nMon Jan  1 00:00:00 2001`,
      ],
      ["a process id with no start time", String(process.pid)],
      ["no process", "none"],
      ["no process id", ""],
      ["the process group id 0", "0"],
      ["the process id -1, which signals every process", "-1"],
    ])("takes over a stale lock that names %s", async (_name, holder) => {
      const lock = writeLock("aoyama-feature-x", holder);
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => readFileSync(lock, "utf-8"))
        )
      ).resolves.toBe(await holderText(process.pid));
      expect(readdirSync(path.dirname(lock))).toStrictEqual([]);
    });

    it.each([
      ["reads", "read"],
      ["moves", "rename"],
    ] as const)(
      "takes over a stale lock that a second create removes before this one %s it",
      async (_name, call) => {
        const lock = writeLock("aoyama-feature-x", "none");
        onceBefore(call, lock, () => {
          rmSync(lock);
        });
        await expect(
          holdRacing(
            "aoyama-feature-x",
            giving(() => "taken")
          )
        ).resolves.toBe("taken");
      }
    );

    it("writes the whole text of the lock before the lock file appears", async () => {
      const lock = lockOf("aoyama-feature-x");
      const before: string[] = [];
      onceBefore("link", lock, () => {
        const dir = path.dirname(lock);
        before.push(
          String(existsSync(lock)),
          ...readdirSync(dir).map((file) =>
            readFileSync(path.join(dir, file), "utf-8")
          )
        );
      });
      await holdRacing(
        "aoyama-feature-x",
        giving(() => "held")
      );
      expect(before).toStrictEqual(["false", await holderText(process.pid)]);
    });

    it("gives one holder when a second create takes over the same stale lock first, and keeps the lock of that create", async () => {
      const lock = writeLock("aoyama-feature-x", "none");
      const first = await holderText(1);
      onceBefore("rename", lock, () => {
        writeFileSync(lock, first);
      });
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "second")
        )
      ).rejects.toMatchObject({
        code: "path_conflict",
        message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process 1`,
      });
      expect(readFileSync(lock, "utf-8")).toBe(first);
      expect(readdirSync(path.dirname(lock))).toStrictEqual([
        "aoyama-feature-x.lock",
      ]);
    });

    it("gives the result of the work when the lock is gone before the work ends", async () => {
      const lock = lockOf("aoyama-feature-x");
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => {
            rmSync(lock);

            return "done";
          })
        )
      ).resolves.toBe("done");
    });

    it("gives the result of the work when the lock goes while this create removes it", async () => {
      const lock = lockOf("aoyama-feature-x");

      const work = giving(() => {
        onceBefore("rm", lock, () => {
          rmSync(lock);
        });

        return "done";
      });

      await expect(holdRacing("aoyama-feature-x", work)).resolves.toBe("done");
    });

    it("leaves a lock that a different holder wrote after the work removed the lock of this create", async () => {
      const lock = lockOf("aoyama-feature-x");
      const other = await holderText(1);
      await holdRacing(
        "aoyama-feature-x",
        giving(() => {
          rmSync(lock);
          writeFileSync(lock, other);
        })
      );
      expect(readFileSync(lock, "utf-8")).toBe(other);
    });

    it("refuses a lock that names a live process of another user with its start time, and keeps that lock", async () => {
      const live = await holderText(1);
      const lock = writeLock("aoyama-feature-x", live);
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "held")
        )
      ).rejects.toMatchObject({
        code: "path_conflict",
        message: `${lock} holds the checkout aoyama-feature-x for the tern-wt process 1`,
      });
      expect(readFileSync(lock, "utf-8")).toBe(live);
    });

    it("reads the start time of the holder with the ps on PATH", async () => {
      const bin = tempDir("ps");
      writeFileSync(
        path.join(bin, "ps"),
        '#!/bin/sh\necho "  Mon Jan  1 00:00:00 2001"\n',
        { mode: 0o755 }
      );
      vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
      writeLock("aoyama-feature-x", `${ended}\nMon Jan  1 00:00:00 2001`);
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "held")
        )
      ).rejects.toMatchObject({ code: "path_conflict" });
    });

    it("throws an error of the file system other than an existing lock", async () => {
      const lock = lockOf("aoyama-feature-x");
      onceBefore("link", lock, () => {
        throw Object.assign(new Error("disk failed"), { code: "EIO" });
      });
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "held")
        )
      ).rejects.toMatchObject({ code: "EIO" });
      expect(readdirSync(path.dirname(lock))).toStrictEqual([]);
    });

    it("throws an error of the file system other than a missing lock when it reads a lock that holds the checkout, and keeps that lock", async () => {
      const lock = writeLock("aoyama-feature-x", "none");
      onceBefore("read", lock, () => {
        throw Object.assign(new Error("disk failed"), { code: "EIO" });
      });
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "held")
        )
      ).rejects.toMatchObject({ code: "EIO" });
      expect(readFileSync(lock, "utf-8")).toBe("none");
    });

    it("throws the error of the file system when it cannot write the lock", async () => {
      const lock = lockOf("aoyama-feature-x");
      mkdirSync(path.dirname(lock), { recursive: true });
      chmodSync(path.dirname(lock), 0o500);

      try {
        await expect(
          holdRacing(
            "aoyama-feature-x",
            giving(() => "held")
          )
        ).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        chmodSync(path.dirname(lock), 0o700);
      }
    });
  });

  describe("the lock folder", () => {
    it("keeps the locks in the folder locks of TERN_WT_HOME, which it makes with mode 700", async () => {
      const seen = await holdRacing(
        "aoyama-feature-x",
        giving(() => existsSync(lockOf("aoyama-feature-x")))
      );

      expect(seen).toBeTruthy();
      expect(statSync(lockFolder()).mode.toString(8).slice(-3)).toBe("700");
    });

    it("keeps the locks in ~/.tern-wt/locks when TERN_WT_HOME is not set", async () => {
      const home = tempDir("home");
      vi.stubEnv("HOME", home);
      vi.stubEnv("TERN_WT_HOME", "");

      const lock = path.join(
        home,
        ".tern-wt",
        "locks",
        "aoyama-feature-x.lock"
      );

      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => readFileSync(lock, "utf-8"))
        )
      ).resolves.toBe(await holderText(process.pid));
    });

    it.each([
      [
        "that the group and other users can write to",
        (folder: string) => {
          mkdirSync(folder, { recursive: true });
          chmodSync(folder, 0o777);
        },
      ],
      [
        "that only the group can also write to",
        (folder: string) => {
          mkdirSync(folder, { recursive: true });
          chmodSync(folder, 0o720);
        },
      ],
      [
        "that only other users can also write to",
        (folder: string) => {
          mkdirSync(folder, { recursive: true });
          chmodSync(folder, 0o702);
        },
      ],
      [
        "that is a symbolic link",
        (folder: string) => {
          const real = tempDir("real-locks");
          chmodSync(real, 0o700);
          mkdirSync(path.dirname(folder), { recursive: true });
          symlinkSync(real, folder);
        },
      ],
    ])(
      "refuses a lock folder %s, and writes no lock",
      async (_name, prepare) => {
        const folder = lockFolder();
        prepare(folder);
        await expect(
          holdRacing(
            "aoyama-feature-x",
            giving(() => "held")
          )
        ).rejects.toMatchObject({
          code: "path_conflict",
          extra: { path: folder },
          message: `${folder} is not a folder that only this user can write, so it cannot hold the checkout locks`,
        });
        expect(readdirSync(folder)).toStrictEqual([]);
      }
    );

    it.each([
      [
        "a file",
        (folder: string) => {
          writeFileSync(folder, "");
        },
      ],
      [
        "a symbolic link to nothing",
        (folder: string) => {
          symlinkSync(path.join(path.dirname(folder), "absent"), folder);
        },
      ],
    ])(
      "refuses %s in the place of the lock folder, and writes nothing beside it",
      async (_name, prepare) => {
        const folder = lockFolder();
        mkdirSync(path.dirname(folder), { recursive: true });
        prepare(folder);
        await expect(
          holdRacing(
            "aoyama-feature-x",
            giving(() => "held")
          )
        ).rejects.toMatchObject({
          code: "path_conflict",
          extra: { path: folder },
        });
        expect(readdirSync(path.dirname(folder))).toStrictEqual(["locks"]);
      }
    );
  });

  describe("the lock of a checkout under races", () => {
    it.each([
      [
        "gives path_conflict when a third create takes the lock",
        () => {
          writeFileSync(lockOf("aoyama-feature-x"), "third");
        },
        { code: "path_conflict" },
      ],
      [
        "throws the error of the file system",
        (): never => {
          throw Object.assign(new Error("disk failed"), { code: "EIO" });
        },
        { code: "EIO" },
      ],
    ])(
      "%s before it puts back the lock of a second create, and removes the moved lock",
      async (_name, effect, expected) => {
        const lock = writeLock("aoyama-feature-x", "none");
        onceBefore("rename", lock, () => {
          writeFileSync(lock, "second");
          onceBefore("link", lock, effect);
        });
        await expect(
          holdRacing(
            "aoyama-feature-x",
            giving(() => "held")
          )
        ).rejects.toMatchObject(expected);
        expect(
          readdirSync(path.dirname(lock)).filter(
            (file) => file !== "aoyama-feature-x.lock"
          )
        ).toStrictEqual([]);
      }
    );

    it("names the lock file when a third create takes the lock before the put-back, and keeps the lock of that create", async () => {
      const lock = writeLock("aoyama-feature-x", "none");
      onceBefore("rename", lock, () => {
        writeFileSync(lock, "second");
        onceBefore("link", lock, () => {
          writeFileSync(lock, "third");
        });
      });
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "held")
        )
      ).rejects.toMatchObject({
        extra: { path: lock },
        message: `${lock} holds the checkout aoyama-feature-x for a different tern-wt process`,
      });
      expect(readFileSync(lock, "utf-8")).toBe("third");
    });

    it("refuses a stale lock that comes back with the same text after this create removed it, and keeps that lock", async () => {
      const lock = writeLock("aoyama-feature-x", "none");
      onceBefore("rename", lock, () => {
        onceBefore("link", lock, () => {
          writeFileSync(lock, "none");
        });
      });
      await expect(
        holdRacing(
          "aoyama-feature-x",
          giving(() => "held")
        )
      ).rejects.toMatchObject({
        code: "path_conflict",
        message: `${lock} holds the checkout aoyama-feature-x for a different tern-wt process`,
      });
      expect(readFileSync(lock, "utf-8")).toBe("none");
    });

    it("gives the result of the work when the lock goes before this create reads it to remove it", async () => {
      const lock = lockOf("aoyama-feature-x");

      const work = giving(() => {
        onceBefore("read", lock, () => {
          rmSync(lock);
        });

        return "done";
      });

      await expect(holdRacing("aoyama-feature-x", work)).resolves.toBe("done");
    });

    it("throws an error of the file system other than a missing lock when it reads the lock to remove it", async () => {
      const lock = lockOf("aoyama-feature-x");

      const work = giving(() => {
        onceBefore("read", lock, () => {
          throw Object.assign(new Error("disk failed"), { code: "EIO" });
        });

        return "done";
      });

      await expect(holdRacing("aoyama-feature-x", work)).rejects.toMatchObject({
        code: "EIO",
      });
    });
  });
});
