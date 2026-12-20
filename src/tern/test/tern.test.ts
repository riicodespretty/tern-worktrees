import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  FIXTURE_BIN,
  prepareRepos,
  tempDir,
  ternLog,
  tmpRepo,
  useSandbox,
  writeTernListing,
} from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { repoRoot } from "@/git/layout/layout.ts";
import {
  blocksUnder,
  close,
  focus,
  ls,
  newSession,
  newTab,
  rename,
  sessionForRepo,
  TERN_APP_BIN,
  ternBin,
  typeInto,
  waitForPrompt,
} from "@/tern/tern.ts";

const appBundle = vi.hoisted(() => ({ present: false }));

vi.mock(import("node:fs"), async (importOriginal) => {
  const actual = await importOriginal();

  const existsSync = (target: Parameters<typeof actual.existsSync>[0]) =>
    target === "/Applications/Tern.app/Contents/MacOS/tern"
      ? appBundle.present
      : actual.existsSync(target);

  return { ...actual, default: { ...actual, existsSync }, existsSync };
});

const block = (id: number, cwd: string | null) => ({
  cwd,
  id,
  program: "sh",
  title: `block ${id}`,
});

describe("tern", () => {
  beforeAll(prepareRepos);

  beforeEach(() => {
    useSandbox();
  });

  describe(ternBin, () => {
    it("prefers TERN_BIN, then TERN_EXE, then the app bundle, then PATH", () => {
      const exe = path.join(FIXTURE_BIN, "omp");
      expect(ternBin()).toBe(path.join(FIXTURE_BIN, "tern"));
      vi.stubEnv("TERN_EXE", exe);
      expect(ternBin()).toBe(path.join(FIXTURE_BIN, "tern"));
      vi.stubEnv("TERN_BIN", "");
      expect(ternBin()).toBe(exe);
      vi.stubEnv("TERN_EXE", "");
      appBundle.present = true;
      const fromBundle = ternBin();
      appBundle.present = false;
      expect([fromBundle, ternBin()]).toStrictEqual([TERN_APP_BIN, "tern"]);
    });

    it.each([
      ["a missing file", "/nonexistent/tern"],
      ["a directory", FIXTURE_BIN],
    ])("skips a TERN_EXE that names %s", (_name, exe) => {
      vi.stubEnv("TERN_BIN", "");
      vi.stubEnv("TERN_EXE", exe);
      expect(ternBin()).toBe("tern");
    });

    it("looks for the app bundle binary of the macOS install", () => {
      expect(TERN_APP_BIN).toBe("/Applications/Tern.app/Contents/MacOS/tern");
    });
  });

  describe("tern commands", () => {
    it("parses ls", async () => {
      const listing = {
        sessions: [
          {
            id: 1,
            name: "main",
            tabs: [{ blocks: [block(3, "/x")], id: 2, name: "tab" }],
          },
        ],
      };

      writeTernListing(listing);
      await expect(ls()).resolves.toStrictEqual(listing);
      expect(ternLog()).toStrictEqual(["ls --json"]);
    });

    it("opens tabs and sessions and returns the block", async () => {
      await expect(newTab("main", "/work")).resolves.toBe(42);
      await expect(newSession("repo", "/work")).resolves.toBe(42);
      expect(ternLog()).toStrictEqual([
        "new tab main --cwd /work --json",
        "new session repo --cwd /work --json",
      ]);
    });

    it("renames, focuses and closes blocks", async () => {
      await rename(42, "feature/x");
      await focus(42);
      await close(42);
      expect(ternLog()).toStrictEqual([
        "rename 42 feature/x --json",
        "focus 42 --json",
        "close 42 --json",
      ]);
    });

    it("types a line into a block without --json", async () => {
      await typeInto(42, "npm ci && npm test");
      expect(ternLog()).toStrictEqual(["run 42 npm ci && npm test"]);
    });

    it.each([
      ["0", true],
      ["124", false],
    ])(
      "waits for the prompt and gives exit %s as %s",
      async (status, expected) => {
        vi.stubEnv("FAKE_TERN_WAIT_STATUS", status);
        await expect(waitForPrompt(42, 30)).resolves.toBe(expected);
        expect(ternLog()).toStrictEqual([
          "wait 42 --until prompt --timeout 30",
        ]);
      }
    );

    it("raises tern_failed when wait exits with another status", async () => {
      vi.stubEnv("FAKE_TERN_WAIT_STATUS", "2");
      await expect(waitForPrompt(42, 30)).rejects.toMatchObject({
        code: "tern_failed",
        message: `${path.join(FIXTURE_BIN, "tern")} exited 2`,
      });
    });

    it.each([
      [
        "close",
        async () => {
          await close(1);
        },
      ],
      ["new", async () => await newTab("main", "/work")],
      ["new", async () => await newSession("repo", "/work")],
      [
        "rename",
        async () => {
          await rename(1, "x");
        },
      ],
      [
        "focus",
        async () => {
          await focus(1);
        },
      ],
      [
        "run",
        async () => {
          await typeInto(1, "npm ci");
        },
      ],
      ["wait", async () => await waitForPrompt(1, 30)],
      ["ls", async () => await ls()],
    ])("raises tern_failed when %s fails", async (verb, call) => {
      vi.stubEnv("FAKE_TERN_FAIL", verb);
      await expect(call()).rejects.toMatchObject({
        code: "tern_failed",
        message: `fake tern: ${verb} failed`,
      });
    });
  });

  describe(blocksUnder, () => {
    it("finds every block in or below a dir", () => {
      const dir = tempDir("tern");
      const worktree = path.join(dir, "wt");
      mkdirSync(path.join(worktree, "sub"), { recursive: true });

      const main = {
        id: 1,
        name: "main",
        tabs: [
          {
            blocks: [
              block(10, worktree),
              block(11, dir),
              block(12, null),
              block(13, ""),
            ],
            id: 2,
            name: "one",
          },
        ],
      };

      const other = {
        id: 3,
        name: "other",
        tabs: [
          {
            blocks: [
              block(20, path.join(worktree, "sub")),
              block(21, `${worktree}x`),
            ],
            id: 4,
            name: "two",
          },
        ],
      };

      const found = blocksUnder({ sessions: [main, other] }, worktree);
      expect(
        found.map((placed) => [
          placed.session.name,
          placed.tab.id,
          placed.block.id,
        ])
      ).toStrictEqual([
        ["main", 2, 10],
        ["other", 4, 20],
      ]);
    });
  });

  describe("blocks without a cwd", () => {
    it("are in no dir and no repository, not even the process cwd", async () => {
      const own = {
        id: 7,
        name: "own",
        tabs: [{ blocks: [block(70, ""), block(71, null)], id: 8, name: "x" }],
      };

      const listing = { sessions: [own] };
      const cwdRoot = await repoRoot(process.cwd());
      expect(cwdRoot).not.toBeNull();
      expect(blocksUnder(listing, process.cwd())).toStrictEqual([]);
      await expect(
        sessionForRepo(listing, String(cwdRoot), [])
      ).resolves.toBeNull();
    });
  });

  describe(sessionForRepo, () => {
    it("gives the first session with a block in the repo", async () => {
      const repo = await tmpRepo();
      const otherRepo = await tmpRepo("other");
      const plain = tempDir("plain");

      const first = {
        id: 1,
        name: "first",
        tabs: [
          {
            blocks: [
              block(10, plain),
              block(11, null),
              block(12, ""),
              block(13, otherRepo.dir),
            ],
            id: 2,
            name: "a",
          },
        ],
      };

      const second = {
        id: 3,
        name: "second",
        tabs: [
          { blocks: [block(20, plain), block(21, repo.dir)], id: 4, name: "b" },
        ],
      };

      const third = {
        id: 5,
        name: "third",
        tabs: [{ blocks: [block(30, repo.dir)], id: 6, name: "c" }],
      };

      const listing = { sessions: [first, second, third] };
      await expect(
        Promise.all([
          sessionForRepo(listing, repo.dir, []),
          sessionForRepo(listing, otherRepo.dir, []),
          sessionForRepo(listing, tempDir("none"), []),
        ])
      ).resolves.toStrictEqual([second, first, null]);
    });

    it("finds a session whose only block is in a checkout of the repo when that checkout is passed", async () => {
      const repo = await tmpRepo("aoyama");
      const checkout = await addFakeCheckout(repo.dir, "aoyama-b");

      const work = {
        id: 1,
        name: "work",
        tabs: [{ blocks: [block(10, checkout)], id: 2, name: "a" }],
      };

      const listing = { sessions: [work] };

      const checkouts = [
        { git: true, name: "aoyama-b", path: checkout, source: repo.dir },
      ];

      await expect(
        Promise.all([
          sessionForRepo(listing, repo.dir, checkouts),
          sessionForRepo(listing, repo.dir, []),
        ])
      ).resolves.toStrictEqual([work, null]);
    });
  });
});
