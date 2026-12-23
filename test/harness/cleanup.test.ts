import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  removeDetached,
  removeStale,
  STALE_MS,
  staleFolders,
} from "./global-setup.ts";

const HOUR_MS = 60 * 60 * 1000;

const unlockTree = (entry: string) => {
  const stat = lstatSync(entry);

  if (stat.isSymbolicLink()) {
    return;
  }

  if (stat.isDirectory()) {
    chmodSync(entry, 0o700);

    for (const name of readdirSync(entry)) {
      unlockTree(path.join(entry, name));
    }

    return;
  }

  chmodSync(entry, 0o600);
};

const scratch = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "cleanup-"));
  onTestFinished(() => {
    unlockTree(dir);
    rmSync(dir, { force: true, recursive: true });
  });

  return dir;
};

const shut = (dir: string) => {
  mkdirSync(path.join(dir, "build", "shut"), { recursive: true });
  writeFileSync(path.join(dir, "build", "shut", "a.txt"), "a");
  chmodSync(path.join(dir, "build", "shut"), 0o000);
  chmodSync(path.join(dir, "build"), 0o500);
};

describe(staleFolders, () => {
  it.each([
    ["tern-wt-templates-a", true, 7 * HOUR_MS, true, ["tern-wt-templates-a"]],
    ["tern-wt-templates-a", true, 7 * HOUR_MS, false, []],
    ["tern-wt-templates-a", true, STALE_MS, true, []],
    ["tern-wt-templates-a", true, 5 * HOUR_MS, true, []],
    ["tern-wt-templates-a", false, 7 * HOUR_MS, true, []],
    ["x-tern-wt-templates-a", true, 7 * HOUR_MS, true, []],
    ["tern-wt-template-a", true, 7 * HOUR_MS, true, []],
  ])(
    "removes %s (a folder: %s) of age %i (of this user: %s): %j",
    (name, folder, ageMs, own, removed) => {
      expect(staleFolders([{ ageMs, folder, name, own }])).toStrictEqual(
        removed
      );
    }
  );
});

describe(removeDetached, () => {
  it("removes a copy that holds a folder of mode 000 in a folder of mode 500", async () => {
    const copy = path.join(scratch(), "t-copy");
    shut(copy);

    await once(removeDetached([copy]), "exit");

    expect(existsSync(copy)).toBeFalsy();
  });
});

describe(removeStale, () => {
  it("removes only the old templates folders of the folder, with their shut folders, and follows no symbolic link", async () => {
    const tmp = scratch();
    const old = new Date(Date.now() - 7 * HOUR_MS);
    const outside = path.join(scratch(), "tern-wt-templates-target");
    mkdirSync(outside);

    for (const name of ["tern-wt-templates-old", "tern-wt-templates-new"]) {
      shut(path.join(tmp, name));
    }

    symlinkSync(outside, path.join(tmp, "tern-wt-templates-link"));
    mkdirSync(path.join(tmp, "other-old"));

    for (const name of ["tern-wt-templates-old", "other-old"]) {
      utimesSync(path.join(tmp, name), old, old);
    }

    utimesSync(outside, old, old);
    await removeStale(tmp);
    await vi.waitFor(
      () => {
        expect(existsSync(path.join(tmp, "tern-wt-templates-old"))).toBeFalsy();
      },
      { interval: 20, timeout: 10_000 }
    );

    expect({
      left: readdirSync(tmp).toSorted(),
      none: await removeStale(path.join(tmp, "other-old")),
      outside: existsSync(outside),
    }).toStrictEqual({
      left: ["other-old", "tern-wt-templates-link", "tern-wt-templates-new"],
      none: null,
      outside: true,
    });
  });
});
