import { mkdirSync } from "node:fs";
import path from "node:path";

import { useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it } from "vite-plus/test";

import { CliError } from "@/core/proc/proc.ts";
import { openCheckoutThen } from "@/ovnfs/checkout-place.ts";
import {
  checkoutHeads,
  checkoutMount,
  checkoutsByBranch,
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
      new Map([["feature", managed]])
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
