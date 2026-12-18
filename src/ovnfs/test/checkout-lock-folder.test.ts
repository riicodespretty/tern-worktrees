import {
  chmodSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { tempDir, useSandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { rejection } from "@/core/test/proc.test-utils.ts";
import { holdCheckout, lockHost } from "@/ovnfs/checkout-place.ts";

/** The user id of the process. */
const OWN_UID = process.getuid?.() ?? 0;

/** True when the tests run as root, who can read and write a folder with each mode. */
const AS_ROOT = OWN_UID === 0;

/**
 * Runs `holdCheckout` with work that gives `held`.
 *
 * @param host - The file system calls and the user id of the lock.
 * @returns The value that the work gives, which is `held`.
 */
const hold = async (host = lockHost): Promise<string> =>
  await holdCheckout(
    "aoyama-feature-x",
    async () => await Promise.resolve("held"),
    host
  );

/**
 * The `path_conflict` error that names the folder `folder`.
 *
 * @param folder - The path of the folder that the error names.
 * @returns The shape of the `path_conflict` error for `folder`.
 */
const conflictAt = (folder: string) => ({
  code: "path_conflict",
  extra: { path: folder },
  message: `${folder} is not a folder that only this user can write, so it cannot hold the checkout locks`,
});

/**
 * Sets `TERN_WT_HOME` to the path `home` in a new temporary folder, and gives that path.
 *
 * @param name - The name of the new temporary folder.
 * @returns The path `home` in the new temporary folder.
 */
const homeIn = (name: string): string => {
  const home = path.join(tempDir(name), "home");
  vi.stubEnv("TERN_WT_HOME", home);

  return home;
};

describe("the tern-wt folder of the checkout locks", () => {
  beforeEach(() => {
    useSandbox();
  });

  it("makes the tern-wt folder and each parent folder that is not there with mode 700", async () => {
    const parent = path.join(tempDir("fresh"), "parent");
    const home = path.join(parent, "home");
    vi.stubEnv("TERN_WT_HOME", home);
    await expect(hold()).resolves.toBe("held");
    expect(
      [parent, home, path.join(home, "locks")].map((folder) =>
        statSync(folder).mode.toString(8).slice(-3)
      )
    ).toStrictEqual(["700", "700", "700"]);
  });

  it.each([
    ["the group can write to", 0o770],
    ["other users can write to", 0o707],
  ])(
    "refuses a tern-wt folder that %s, and makes no lock folder in it",
    async (_name, mode) => {
      const home = process.env.TERN_WT_HOME ?? "";
      chmodSync(home, mode);
      await expect(rejection(hold())).resolves.toMatchObject(conflictAt(home));
      expect(readdirSync(home)).toStrictEqual([]);
    }
  );

  it("refuses a tern-wt folder of a different user, and makes no lock folder in it", async () => {
    const home = process.env.TERN_WT_HOME ?? "";
    await expect(
      rejection(hold({ ...lockHost, uid: () => OWN_UID + 1 }))
    ).resolves.toMatchObject(conflictAt(home));
    expect(readdirSync(home)).toStrictEqual([]);
  });

  it("keeps the locks in a tern-wt folder that is a symbolic link to a folder that only this user can write", async () => {
    const real = tempDir("real-home");
    chmodSync(real, 0o700);
    symlinkSync(real, homeIn("linked"));
    await expect(
      holdCheckout(
        "aoyama-feature-x",
        async () => await Promise.resolve(readdirSync(path.join(real, "locks")))
      )
    ).resolves.toStrictEqual(["aoyama-feature-x.lock"]);
    expect(readdirSync(path.join(real, "locks"))).toStrictEqual([]);
  });

  it("keeps the lock in the folder that the link of the tern-wt folder went to, when the link changes while it holds the lock", async () => {
    const real = tempDir("first-home");
    const second = tempDir("second-home");
    chmodSync(real, 0o700);
    const home = homeIn("moved");
    symlinkSync(real, home);
    await holdCheckout("aoyama-feature-x", async () => {
      rmSync(home);
      symlinkSync(second, home);
      await Promise.resolve();
    });
    expect([
      readdirSync(path.join(real, "locks")),
      readdirSync(second),
    ]).toStrictEqual([[], []]);
  });
});

describe("a path that cannot be the tern-wt folder of the checkout locks", () => {
  beforeEach(() => {
    useSandbox();
  });

  it.each([
    [
      "a file",
      (home: string): void => {
        writeFileSync(home, "");
      },
    ],
    [
      "a symbolic link to nothing",
      (home: string): void => {
        symlinkSync(path.join(path.dirname(home), "absent"), home);
      },
    ],
    [
      "a symbolic link to a folder that the group can write to",
      (home: string): void => {
        const real = tempDir("shared-home");
        chmodSync(real, 0o770);
        symlinkSync(real, home);
      },
    ],
  ])(
    "refuses %s in the place of the tern-wt folder",
    async (_name, prepare) => {
      const home = homeIn("place");
      prepare(home);
      await expect(rejection(hold())).resolves.toMatchObject(conflictAt(home));
      expect(readdirSync(path.dirname(home))).toStrictEqual(["home"]);
    }
  );

  it("refuses a tern-wt folder whose parent is a file", async () => {
    const file = path.join(tempDir("file-parent"), "file");
    writeFileSync(file, "");
    const home = path.join(file, "home");
    vi.stubEnv("TERN_WT_HOME", home);
    await expect(rejection(hold())).resolves.toMatchObject(conflictAt(home));
  });

  it.skipIf(AS_ROOT).each([
    ["read", 0o000],
    ["write to", 0o500],
  ])(
    "refuses a tern-wt folder whose parent this user cannot %s",
    async (_name, mode) => {
      const home = homeIn("closed-parent");
      const parent = path.dirname(home);
      chmodSync(parent, mode);

      try {
        await expect(rejection(hold())).resolves.toMatchObject(
          conflictAt(home)
        );
      } finally {
        chmodSync(parent, 0o700);
      }

      expect(readdirSync(parent)).toStrictEqual([]);
    }
  );

  it.each([
    ["is", (loop: string): string => loop],
    ["is below", (loop: string): string => path.join(loop, "home")],
  ])(
    "refuses a tern-wt folder that %s a symbolic link to itself",
    async (_name, homeOf) => {
      const loop = path.join(tempDir("loop"), "loop");
      symlinkSync(loop, loop);
      const home = homeOf(loop);
      vi.stubEnv("TERN_WT_HOME", home);
      await expect(rejection(hold())).resolves.toMatchObject(conflictAt(home));
    }
  );

  it("throws each other error of the file system as it is", async () => {
    vi.stubEnv(
      "TERN_WT_HOME",
      path.join(tempDir("long-name"), "n".repeat(300))
    );
    await expect(hold()).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  });
});
