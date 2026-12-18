import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  FIXTURE_BIN,
  git,
  gitShim,
  ignoreGlobally,
  ovnfsLog,
  tempDir,
  tmpRepo,
  useOvnfs,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { loadConfig } from "@/config/config.ts";
import type { CheckoutMode } from "@/config/config.ts";
import { rejection } from "@/core/test/proc.test-utils.ts";
import {
  checkoutBackend,
  checkoutHeads,
  checkoutContaining,
  checkoutMount,
  checkoutName,
  findOvnfs,
  knownCheckouts,
  checkoutsByBranch,
  listCheckouts,
  managedCheckouts,
  openCheckout,
  removeCheckout,
  reusableCheckout,
  sourceDirOf,
} from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

const FAKE_OVNFS = path.join(FIXTURE_BIN, "ovnfs");

/**
 * Makes `TERN_WT_OVNFS` a script that runs the shell `body`.
 *
 * @param body - The shell commands that the script runs.
 * @returns The path of the script file.
 */
const scriptOvnfs = (body: string): string => {
  const file = path.join(tempDir("ovnfs-script"), "ovnfs");
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  vi.stubEnv("TERN_WT_OVNFS", file);

  return file;
};

/**
 * A checkout record as `ovnfs ls --json` gives it. `isGit` is its `git` field.
 *
 * @param name - The name of the checkout, which also gives its path in `/m`.
 * @param source - The folder that the checkout comes from.
 * @param isGit - The value of the `git` field, true when the checkout is a git checkout.
 * @returns The checkout record with the path `/m/<name>`.
 */
const entry = (name: string, source: string, isGit = true): OvnfsCheckout => ({
  name,
  source,
  git: isGit,
  path: `/m/${name}`,
});

describe("ovnfs", () => {
  beforeEach(() => {
    useSandbox();
  });

  describe(findOvnfs, () => {
    it("finds no ovnfs in the sandbox, also with the fake ovnfs on PATH", () => {
      expect(findOvnfs()).toBeNull();
    });

    it("prefers TERN_WT_OVNFS, then ovnfs on PATH", () => {
      vi.stubEnv("TERN_WT_OVNFS", FAKE_OVNFS);
      expect(findOvnfs()).toBe(FAKE_OVNFS);
      vi.stubEnv("TERN_WT_OVNFS", "");
      const dir = tempDir("path");
      writeFileSync(path.join(dir, "ovnfs"), "#!/bin/sh\n", { mode: 0o755 });
      vi.stubEnv("PATH", `${dir}${path.delimiter}${FIXTURE_BIN}`);
      expect(findOvnfs()).toBe(path.join(dir, "ovnfs"));
      vi.stubEnv("TERN_WT_OVNFS", undefined);
      expect(findOvnfs()).toBe(path.join(dir, "ovnfs"));
    });
  });

  describe(checkoutBackend, () => {
    it.each<[CheckoutMode, boolean, string | null]>([
      ["auto", true, FAKE_OVNFS],
      ["linked", true, null],
      ["auto", false, null],
    ])(
      "gives the ovnfs binary for checkout %s with the fake installed: %s",
      (checkout, installed, expected) => {
        if (installed) {
          useOvnfs();
        }

        expect(checkoutBackend({ ...loadConfig(), checkout })).toBe(expected);
      }
    );
  });

  describe(checkoutName, () => {
    it("joins the folder name of the main checkout and the slug of the branch", () => {
      expect(checkoutName("/src/aoyama", "feature/x/y")).toBe(
        "aoyama-feature-x-y"
      );
    });
  });

  describe(openCheckout, () => {
    it("opens a checkout at the commit with the ignored files of the main checkout and without its uncommitted changes", async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo("aoyama");
      await ignoreGlobally(".env");
      writeFileSync(path.join(repo.dir, ".env"), "KEY=1\n");
      writeFileSync(path.join(repo.dir, "README.md"), "changed\n");
      const head = await git(repo.dir, "rev-parse", "HEAD");
      const sha = head.trim();

      const checkout = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-x",
        sha
      );

      expect(checkout).toBe(path.join(mount, "aoyama-feature-x"));
      expect(ovnfsLog()).toStrictEqual([
        `new ${repo.dir} --name aoyama-feature-x --rev ${sha}`,
      ]);
      const checkoutHead = await git(checkout, "rev-parse", "HEAD");
      expect(checkoutHead.trim()).toBe(sha);
      expect(readFileSync(path.join(checkout, ".env"), "utf-8")).toBe(
        "KEY=1\n"
      );
      expect(readFileSync(path.join(checkout, "README.md"), "utf-8")).toBe(
        "test\n"
      );
    });

    it("gives the last line that ovnfs prints", async () => {
      const bin = scriptOvnfs(String.raw`printf 'progress\n/x/co\n'`);
      await expect(
        openCheckout(bin, "/src/aoyama", "aoyama-x", "abc")
      ).resolves.toBe("/x/co");
    });

    it("fails ovnfs_failed when ovnfs prints no path", async () => {
      const bin = scriptOvnfs("exit 0");
      await expect(
        openCheckout(bin, "/src/aoyama", "aoyama-x", "abc")
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "ovnfs new printed no path",
      });
    });

    it("fails ovnfs_failed with the message of ovnfs when ovnfs fails", async () => {
      useOvnfs();
      vi.stubEnv("FAKE_OVNFS_FAIL", "new");
      const repo = await tmpRepo("aoyama");
      await expect(
        openCheckout(FAKE_OVNFS, repo.dir, "aoyama-x", "HEAD")
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: new failed",
      });
    });
  });

  describe(listCheckouts, () => {
    it("lists the checkouts that ovnfs opened", async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo("aoyama");
      await openCheckout(FAKE_OVNFS, repo.dir, "aoyama-feature-x", "HEAD");
      await expect(listCheckouts(FAKE_OVNFS)).resolves.toStrictEqual([
        {
          git: true,
          name: "aoyama-feature-x",
          path: path.join(mount, "aoyama-feature-x"),
          source: repo.dir,
        },
      ]);
    });

    it("keeps a checkout that is not a git checkout and drops each entry without the fields it reads", async () => {
      const entries = [
        { git: true, name: "a", path: "/m/a", source: "/s" },
        { git: false, name: "b", path: "/m/b", source: "/s" },
        { name: "c", path: "/m/c", source: "/s" },
        { git: "true", name: "d", path: "/m/d", source: "/s" },
        { git: true, name: 1, path: "/m/e", source: "/s" },
        { git: true, name: "f", path: 1, source: "/s" },
        { git: true, name: "g", path: "/m/g" },
        "text",
        null,
      ];

      const bin = scriptOvnfs(
        `echo '${JSON.stringify({ checkouts: entries, snapshots: [] })}'`
      );

      await expect(listCheckouts(bin)).resolves.toStrictEqual([
        { git: true, name: "a", path: "/m/a", source: "/s" },
        { git: false, name: "b", path: "/m/b", source: "/s" },
      ]);
    });

    it("fails ovnfs_failed with the message of ovnfs when ovnfs fails", async () => {
      useOvnfs();
      vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
      await expect(listCheckouts(FAKE_OVNFS)).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: ls failed",
      });
    });

    it.each(["null", "[]", "{}", '{"checkouts":{}}'])(
      "fails ovnfs_failed when ovnfs prints %s",
      async (printed) => {
        const bin = scriptOvnfs(`echo '${printed}'`);
        await expect(listCheckouts(bin)).rejects.toMatchObject({
          code: "ovnfs_failed",
          message: "ovnfs ls --json printed no list of checkouts",
        });
      }
    );

    it("fails ovnfs_failed with the message of the JSON parser when ovnfs prints no JSON", async () => {
      const bin = scriptOvnfs("echo 'not json'");
      const error = await rejection(listCheckouts(bin));
      expect(error.code).toBe("ovnfs_failed");
      expect(error.message).toMatch(
        /^ovnfs ls --json printed no list of checkouts: \S/u
      );
    });
  });

  describe(checkoutHeads, () => {
    it("gives the branch and the commit time of HEAD, and the time 0 when git cannot read it", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");

      const dir = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-mine",
        "HEAD"
      );

      await git(dir, "switch", "--quiet", "-c", "feature/mine");
      const [checkout] = await listCheckouts(FAKE_OVNFS);
      const time = await git(dir, "log", "-1", "--format=%ct", "HEAD");
      await expect(checkoutHeads([checkout])).resolves.toStrictEqual([
        { branch: "feature/mine", date: Number(time), path: dir },
      ]);
      await gitShim(
        'if [ "$3" = "log" ]; then echo "fatal: bad object" >&2; exit 128; fi'
      );
      await expect(checkoutHeads([checkout])).resolves.toStrictEqual([
        { branch: "feature/mine", date: 0, path: dir },
      ]);
    });
  });

  describe(knownCheckouts, () => {
    it.each<[CheckoutMode, boolean]>([
      ["linked", true],
      ["auto", false],
    ])(
      "gives no checkout and starts no ovnfs for checkout %s with the fake installed: %s",
      async (checkout, installed) => {
        if (installed) {
          useOvnfs();
        }

        await expect(
          knownCheckouts({ ...loadConfig(), checkout })
        ).resolves.toStrictEqual([]);
        expect(ovnfsLog()).toStrictEqual([]);
      }
    );

    it("gives the checkouts of ovnfs for checkout auto", async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo("aoyama");
      await openCheckout(FAKE_OVNFS, repo.dir, "aoyama-feature-x", "HEAD");
      await expect(knownCheckouts(loadConfig())).resolves.toStrictEqual([
        {
          git: true,
          name: "aoyama-feature-x",
          path: path.join(mount, "aoyama-feature-x"),
          source: repo.dir,
        },
      ]);
      expect(ovnfsLog().at(-1)).toBe("ls --json");
    });
  });

  describe(managedCheckouts, () => {
    it("keeps each git checkout named <repo>-… whose source is the main checkout, also through a symbolic link", () => {
      const tmp = tempDir("managed");
      const main = path.join(tmp, "aoyama");
      const link = path.join(tmp, "links", "aoyama");
      const other = path.join(tmp, "other", "aoyama");
      mkdirSync(main);
      mkdirSync(other, { recursive: true });
      mkdirSync(path.dirname(link));
      symlinkSync(main, link);
      const kept = [entry("aoyama-x", main), entry("aoyama-y", link)];

      const all = [
        ...kept,
        entry("aoyama-w", main, false),
        entry("fix", main),
        entry("aoyamax-1", main),
        entry("aoyama-z", other),
        entry("aoyama-gone", path.join(tmp, "gone", "aoyama")),
      ];

      expect(managedCheckouts(all, main)).toStrictEqual(kept);
      expect(managedCheckouts(all, link)).toStrictEqual(kept);
    });

    it("compares a main checkout and a source that are not on disk", () => {
      const gone = path.join(tempDir("managed"), "gone", "aoyama");
      const kept = entry("aoyama-x", gone);
      expect(
        managedCheckouts(
          [kept, entry("aoyama-y", path.join(gone, "sub"))],
          gone
        )
      ).toStrictEqual([kept]);
    });
  });

  describe(checkoutContaining, () => {
    const first = entry("aoyama-x", "/s");
    const second = entry("aoyama-x2", "/s");

    it.each([
      ["/m/aoyama-x", first],
      ["/m/aoyama-x/src/a", first],
      ["/m/aoyama-x2/b", second],
      ["/m/other", null],
    ])("finds the checkout that holds %s", (dir, expected) => {
      expect(checkoutContaining([first, second], dir)).toStrictEqual(expected);
    });
  });

  describe(sourceDirOf, () => {
    const main = entry("aoyama-a", "/src/aoyama");
    const nested = entry("aoyama-b", "/m/aoyama-a");

    it.each([
      ["/m/plain", "/m/plain"],
      ["/m/aoyama-a/src", "/src/aoyama"],
      ["/m/aoyama-b/src", "/src/aoyama"],
    ])("gives the folder that %s stands for", (dir, expected) => {
      expect(sourceDirOf([main, nested], dir)).toBe(expected);
    });

    it("stops at the first checkout that it reaches again when two records name each other as source", () => {
      expect(
        sourceDirOf([entry("c1", "/m/c2"), entry("c2", "/m/c1")], "/m/c1/src")
      ).toBe("/m/c1");
    });
  });

  describe(checkoutsByBranch, () => {
    it("maps the HEAD branch of each managed checkout to the first checkout on it, whatever its name, and skips a detached or unmanaged checkout", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");

      const renamed = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-renamed",
        "HEAD"
      );

      await git(renamed, "switch", "--quiet", "-c", "feature/x");

      const second = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-second",
        "HEAD"
      );

      await git(second, "switch", "--quiet", "-c", "feature/x");
      await openCheckout(FAKE_OVNFS, repo.dir, "aoyama-detached", "HEAD");
      const other = await openCheckout(FAKE_OVNFS, repo.dir, "other-y", "HEAD");
      await git(other, "switch", "--quiet", "-c", "feature/y");
      const all = await listCheckouts(FAKE_OVNFS);
      const byBranch = await checkoutsByBranch(all, repo.dir);
      expect([...byBranch.keys()]).toStrictEqual(["feature/x"]);
      expect(byBranch.get("feature/x")?.path).toBe(renamed);
    });
  });

  describe(reusableCheckout, () => {
    it("gives a managed checkout on the branch to reuse, a detached managed checkout of the name to finish, else null", async () => {
      useOvnfs();
      const repo = await tmpRepo("aoyama");

      const mine = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-mine",
        "HEAD"
      );

      await git(mine, "switch", "--quiet", "-c", "feature/mine");

      const left = await openCheckout(
        FAKE_OVNFS,
        repo.dir,
        "aoyama-feature-x",
        "HEAD"
      );

      const all = await listCheckouts(FAKE_OVNFS);

      const [reused, finished] = [
        all.find((c) => c.path === mine),
        all.find((c) => c.path === left),
      ];

      await expect(
        reusableCheckout(all, repo.dir, "aoyama-feature-mine", "feature/mine")
      ).resolves.toStrictEqual({ reuse: reused });
      await expect(
        reusableCheckout(all, repo.dir, "aoyama-feature-x", "feature/x")
      ).resolves.toStrictEqual({ left: finished });
      await expect(
        reusableCheckout(all, repo.dir, "aoyama-feature-y", "feature/y")
      ).resolves.toBeNull();
    });

    it.each([
      [
        "a checkout of a different folder",
        (main: string): OvnfsCheckout =>
          entry("aoyama-feature-x", path.join(path.dirname(main), "other")),
      ],
      [
        "a checkout that is not a git checkout",
        (main: string): OvnfsCheckout => entry("aoyama-feature-x", main, false),
      ],
    ])(
      "refuses %s with the name, with path_conflict",
      async (_name, holder) => {
        const repo = await tmpRepo("aoyama");
        const taken = holder(repo.dir);
        await expect(
          reusableCheckout([taken], repo.dir, "aoyama-feature-x", "feature/x")
        ).rejects.toMatchObject({
          code: "path_conflict",
          extra: { path: taken.path },
        });
      }
    );
  });

  describe(checkoutMount, () => {
    it("gives the mount that ovnfs status prints", async () => {
      const mount = useOvnfs();
      await expect(checkoutMount(FAKE_OVNFS)).resolves.toBe(mount);
    });

    it("fails with ovnfs_failed and the message of ovnfs when ovnfs status fails", async () => {
      vi.stubEnv("FAKE_OVNFS_FAIL", "status");
      await expect(checkoutMount(FAKE_OVNFS)).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: status failed",
      });
    });

    it.each(["not json", "null", '{"mount":7}'])(
      "fails with ovnfs_failed when ovnfs status prints %s",
      async (status) => {
        const bin = scriptOvnfs(`printf '%s' '${status}'`);
        await expect(checkoutMount(bin)).rejects.toMatchObject({
          code: "ovnfs_failed",
          message: "ovnfs status --json printed no mount",
        });
      }
    );
  });

  describe(removeCheckout, () => {
    it("removes the checkout with --force and the ovnfs remote of the main checkout", async () => {
      const mount = useOvnfs();
      const repo = await tmpRepo("aoyama");
      await openCheckout(FAKE_OVNFS, repo.dir, "aoyama-feature-x", "HEAD");
      await expect(git(repo.dir, "remote")).resolves.toContain(
        "ovnfs/aoyama-feature-x"
      );
      await removeCheckout(FAKE_OVNFS, "aoyama-feature-x");
      expect(ovnfsLog().at(-1)).toBe("rm --force aoyama-feature-x");
      expect(existsSync(path.join(mount, "aoyama-feature-x"))).toBeFalsy();
      await expect(listCheckouts(FAKE_OVNFS)).resolves.toStrictEqual([]);
      await expect(git(repo.dir, "remote")).resolves.not.toContain(
        "ovnfs/aoyama-feature-x"
      );
    });

    it("fails ovnfs_failed with the message of ovnfs when ovnfs fails", async () => {
      useOvnfs();
      vi.stubEnv("FAKE_OVNFS_FAIL", "rm");
      await expect(
        removeCheckout(FAKE_OVNFS, "aoyama-x")
      ).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: rm failed",
      });
    });
  });
});
