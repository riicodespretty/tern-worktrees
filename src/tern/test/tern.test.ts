import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { sessionForRepo, TERN_APP_BIN, ternBin } from "@/tern/tern.ts";

const app = vi.hoisted(() => ({ installed: false }));

vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal();

  const existsSync = ((file) =>
    String(file) === "/Applications/Tern.app/Contents/MacOS/tern"
      ? app.installed
      : actual.existsSync(file)) satisfies typeof actual.existsSync;

  return { ...actual, existsSync, default: { ...actual, existsSync } };
});

describe(ternBin, () => {
  const repo = useRepo("plain");

  it.each([
    ["TERN_BIN", "/x/tern", "EXE", true, "/x/tern"],
    ["an executable TERN_EXE", undefined, "EXE", true, "EXE"],
    ["the app bundle", undefined, "/no/tern", true, TERN_APP_BIN],
    ["tern on PATH", undefined, "", false, "tern"],
  ])("prefers %s", (_name, bin, exe, installed, expected) => {
    const file = path.join(repo.home, "tern-exe");
    writeFileSync(file, "");
    chmodSync(file, 0o755);
    vi.stubEnv("TERN_BIN", bin);
    vi.stubEnv("TERN_EXE", exe.replace("EXE", file));
    app.installed = installed;
    expect(ternBin()).toBe(expected.replace("EXE", file));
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
