import { chmodSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  focus,
  placedUnder,
  processOf,
  sessionForRepo,
  TERN_APP_BIN,
  ternBin,
  typeInto,
  waitForPrompt,
} from "@/tern/tern.ts";

describe(ternBin, () => {
  const repo = useRepo("plain");

  it.each([
    ["TERN_BIN", "/x/tern", "EXE", true, "/x/tern"],
    ["an executable TERN_EXE", undefined, "EXE", true, "EXE"],
    ["the app bundle", undefined, "/no/tern", true, "APP"],
    ["tern on PATH", undefined, "", false, "tern"],
  ])("prefers %s", (_name, bin, exe, installed, expected) => {
    const file = path.join(repo.home, "tern-exe");
    const appFile = path.join(repo.home, "tern-app");
    writeFileSync(file, "");
    chmodSync(file, 0o755);

    if (installed) {
      writeFileSync(appFile, "");
    }

    vi.stubEnv("TERN_BIN", bin);
    vi.stubEnv("TERN_EXE", exe.replace("EXE", file));

    expect(ternBin(appFile)).toBe(
      expected.replace("EXE", file).replace("APP", appFile)
    );
  });

  it("defaults the app bundle path to TERN_APP_BIN", () => {
    vi.stubEnv("TERN_BIN", undefined);
    vi.stubEnv("TERN_EXE", "");

    expect(TERN_APP_BIN).toBe("/Applications/Tern.app/Contents/MacOS/tern");
    expect(ternBin()).toBe(existsSync(TERN_APP_BIN) ? TERN_APP_BIN : "tern");
  });
});

describe("ternBin in a test worker with no useRepo", () => {
  it("gives a binary that is no Tern, also when TERN_BIN is unset", () => {
    const tern = ternBin();
    vi.stubEnv("TERN_BIN", "");
    const fallback = ternBin();
    vi.unstubAllEnvs();

    expect([tern, fallback]).toStrictEqual([
      "/usr/bin/false",
      "/usr/bin/false",
    ]);
  });
});

const session = (id: number, cwd: string) => ({
  name: `s${id}`,
  tabs: [{ blocks: [{ cwd, id, program: "zsh", title: "" }], name: null, id }],
  id,
});

describe(sessionForRepo, () => {
  const repo = useRepo("checkout");

  it("finds the session of a block in a checkout of the repository, and skips a block with no folder", async () => {
    const checkout = path.join(
      path.dirname(repo.root),
      "ovnfs",
      "mount",
      "repo-feature"
    );

    const listing = { sessions: [session(1, ""), session(2, checkout)] };

    const checkouts = [
      { git: true, name: "repo-feature", path: checkout, source: repo.root },
    ];

    await expect(
      sessionForRepo(listing, repo.root, checkouts)
    ).resolves.toMatchObject({ name: "s2" });
    await expect(sessionForRepo(listing, repo.root, [])).resolves.toBeNull();
  });
});

const zsh = { argv: ["zsh"], cwd: null, name: "zsh", pid: 30 };

interface MalformedProcess {
  argv?: unknown;
  cwd?: unknown;
  name?: unknown;
  pid?: unknown;
}

const ofChild = (child: MalformedProcess) => ({
  child,
  foreground: null,
});

describe(processOf, () => {
  useRepo("plain");

  it("reads the child and the foreground process of a block", async () => {
    const top = { ...zsh, cwd: "/w", name: "top", pid: 31 };

    const tern = fakeTool("tern", () => ({
      stdout: JSON.stringify({ child: zsh, foreground: top }),
    }));

    await expect(processOf(7)).resolves.toStrictEqual({
      child: zsh,
      foreground: top,
    });
    expect(tern.calls).toStrictEqual([["process", "7", "--json"]]);
  });

  it.each([
    ["a null snapshot", null],
    ["a child that is an empty object", ofChild({})],
    ["a child with no pid", ofChild({ argv: ["zsh"], cwd: null, name: "zsh" })],
    ["a child with a pid that is no integer", ofChild({ ...zsh, pid: 1.5 })],
    ["a child with a name that is no string", ofChild({ ...zsh, name: 5 })],
    ["a child with an argv that is no list", ofChild({ ...zsh, argv: "zsh" })],
    ["a child with a cwd that is no string", ofChild({ ...zsh, cwd: 5 })],
    ["a foreground that is no process", { child: zsh, foreground: {} }],
    ["a foreground that is missing", { child: null }],
  ])("fails with tern_failed for %s", async (_name, snapshot) => {
    fakeTool("tern", () => ({ stdout: JSON.stringify(snapshot) }));

    await expect(processOf(7)).rejects.toMatchObject({
      code: "tern_failed",
      message: "Cannot inspect block 7: Invalid Tern process snapshot",
    });
  });
});

const block = (id: number, cwd: string | null) => ({
  cwd,
  id,
  program: "zsh",
  title: "",
});

describe(placedUnder, () => {
  it("finds the blocks in a folder, and none with no folder or an empty folder", () => {
    const dir = process.cwd();
    const inside = block(3, path.join(dir, "src"));

    const tab = {
      blocks: [block(1, ""), block(2, null), inside],
      id: 10,
      name: null,
    };

    const listing = {
      detached: [block(4, ""), block(5, null), block(6, dir)],
      sessions: [{ id: 1, name: "s", tabs: [tab] }],
    };

    expect(
      placedUnder(listing, dir).map(({ block: { id } }) => id)
    ).toStrictEqual([3, 6]);
  });
});

describe("tern calls", () => {
  useRepo("plain");

  it("focuses a block, types a line, and names the failure of tern with its trimmed error or its exit status", async () => {
    const tern = fakeTool("tern", (args) =>
      args[0] === "wait"
        ? {
            status: Number(args[1]),
            stderr: " boom \n".repeat(args[1] === "2" ? 1 : 0),
          }
        : {}
    );

    await focus(3);
    await typeInto(4, "npm ci");

    await expect(waitForPrompt(124, 5)).resolves.toBeFalsy();
    await expect(waitForPrompt(2, 5)).rejects.toMatchObject({
      code: "tern_failed",
      message: "boom",
    });
    await expect(waitForPrompt(3, 5)).rejects.toMatchObject({
      message: `${ternBin()} exited 3`,
    });
    expect(tern.calls.slice(0, 2)).toStrictEqual([
      ["focus", "3", "--json"],
      ["run", "4", "npm ci"],
    ]);
  });

  it("gives the code tern_failed when focusing or typing fails", async () => {
    fakeTool("tern", () => ({ status: 1, stderr: "no block" }));

    await expect(focus(4)).rejects.toMatchObject({
      code: "tern_failed",
      message: "no block",
    });
    await expect(typeInto(4, "x")).rejects.toMatchObject({
      code: "tern_failed",
    });
  });
});
