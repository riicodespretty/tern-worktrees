import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import { openCheckoutThen } from "@/ovnfs/checkout-place.ts";
import {
  checkoutHeads,
  checkoutMount,
  checkoutName,
  isManagedCheckout,
  checkoutsByBranch,
  findOvnfs,
  listCheckouts,
  sourceDirOf,
} from "@/ovnfs/ovnfs.ts";

const ovnfsAnswering = (stdout: string) =>
  fakeTool("ovnfs", () => ({ stdout }));

const NO_LIST = "ovnfs ls --json printed no list of checkouts";

const entry = (name: string, source: string) => ({
  git: true,
  path: `/m/${name}`,
  name,
  source,
});

describe("ovnfs reads", () => {
  const reads = useRepo("checkout");

  it.each([
    ["{", new RegExp(`^${NO_LIST}: \\S`, "u")],
    ["null", new RegExp(`^${NO_LIST}$`, "u")],
    ['{"checkouts":{}}', new RegExp(`^${NO_LIST}$`, "u")],
  ])("refuses the list %s", async (stdout, message) => {
    ovnfsAnswering(stdout);
    const listing = listCheckouts("ovnfs");

    await expect(listing).rejects.toThrow(message);
    await expect(listing).rejects.toHaveProperty("code", "ovnfs_failed");
  });

  it("finds ovnfs on PATH when TERN_WT_OVNFS is empty", () => {
    const bin = path.join(reads.home, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "ovnfs"), "", { mode: 0o755 });
    vi.stubEnv("TERN_WT_OVNFS", "");
    vi.stubEnv("PATH", bin);

    expect(findOvnfs()).toBe(path.join(bin, "ovnfs"));
  });

  it("keeps each entry with a string name, path and source and a boolean git, with only those keys", async () => {
    const valid = { ...entry("a", "/r"), git: false };

    const checkouts = [
      null,
      3,
      { ...valid, git: "yes" },
      { ...valid, name: 1 },
      { ...valid, path: null },
      { ...valid, source: 2 },
      { ...valid, size: 9 },
    ];

    const ovnfs = ovnfsAnswering(JSON.stringify({ checkouts }));

    await expect(listCheckouts("ovnfs")).resolves.toStrictEqual([valid]);
    expect(ovnfs.calls).toStrictEqual([["ls", "--json"]]);
  });

  it("names a checkout from the repository folder and the branch, and knows only a git checkout of the repository with that name", () => {
    expect(checkoutName("/x/My Repo", "Feat/ünï")).toBe("my-repo-feat--n-");

    const own = {
      git: true,
      name: "repo-a",
      path: "/m/repo-a",
      source: reads.root,
    };

    expect(isManagedCheckout(own, reads.root)).toBeTruthy();
    expect(
      isManagedCheckout(
        { ...own, source: path.dirname(reads.root) },
        reads.root
      )
    ).toBeFalsy();
  });

  it("gives the code ovnfs_failed when ovnfs status or ovnfs new fails, and opens the checkout with its name and commit", async () => {
    const ovnfs = fakeTool("ovnfs", (args) =>
      args[0] === "new"
        ? { stdout: "Opening\n/m/repo-z\n" }
        : { status: 1, stderr: "down" }
    );

    const steps: string[] = [];

    await expect(checkoutMount("ovnfs")).rejects.toMatchObject({
      code: "ovnfs_failed",
    });
    await expect(
      openCheckoutThen("ovnfs", reads.root, "repo-z", "c0", async (dir) => {
        steps.push(dir);
        await Promise.resolve();
      })
    ).resolves.toBe("/m/repo-z");
    expect([steps, ovnfs.calls]).toStrictEqual([
      ["/m/repo-z"],
      [
        ["status", "--json"],
        ["new", reads.root, "--name", "repo-z", "--rev", "c0"],
      ],
    ]);

    fakeTool("ovnfs", () => ({ status: 1, stderr: "exists" }));

    await expect(
      openCheckoutThen("ovnfs", reads.root, "repo-z", "c0", async () => {})
    ).rejects.toMatchObject({ code: "ovnfs_failed" });
  });

  it.each(["{", "null", '{"mount":3}'])(
    "refuses the status %s",
    async (stdout) => {
      ovnfsAnswering(stdout);

      await expect(checkoutMount("ovnfs")).rejects.toStrictEqual(
        new CliError("ovnfs_failed", "ovnfs status --json printed no mount")
      );
    }
  );

  it("follows the source of each checkout to the end of the list", () => {
    const all = [entry("a", "/m/b/x"), entry("b", "/r")];

    expect(sourceDirOf(all, "/m/a/src")).toBe("/r");

    const loop = [entry("a", "/m/b/x"), entry("b", "/m/a/y"), entry("c", "/r")];

    expect(sourceDirOf(loop, "/m/a/z")).toBe("/m/a/y");
  });

  it("reads the branch and the commit time of HEAD, 0 without a commit, and skips a detached checkout", async () => {
    const repo = path.join(path.dirname(process.env.HOME ?? ""), "repo");
    const empty = path.join(path.dirname(repo), "empty");
    mkdirSync(empty);

    const checkout = path.join(
      path.dirname(repo),
      "ovnfs",
      "mount",
      "repo-feature"
    );

    await expect(
      checkoutHeads([{ git: true, name: "e", path: empty, source: empty }])
    ).resolves.toStrictEqual([{ branch: null, date: 0, path: empty }]);

    const managed = {
      git: true,
      name: "repo-feature",
      path: checkout,
      source: repo,
    };

    await expect(checkoutsByBranch([managed], repo)).resolves.toStrictEqual(
      new Map([["feature", { ...managed, branch: "feature" }]])
    );

    await reads.git("-C", checkout, "switch", "-q", "--detach");

    await expect(checkoutsByBranch([managed], repo)).resolves.toStrictEqual(
      new Map()
    );
  });

  it("refuses a new checkout when ovnfs prints no path", async () => {
    ovnfsAnswering("\n");

    await expect(
      openCheckoutThen("ovnfs", reads.root, "repo-z", "main", async () => {})
    ).rejects.toStrictEqual(
      new CliError("ovnfs_failed", "ovnfs new printed no path")
    );
  });
});
