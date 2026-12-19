import { existsSync } from "node:fs";
import path from "node:path";

import { succeeded, writeOptions } from "@test/blackbox.test-utils.ts";
import { runCreate, setUpCreate } from "@test/create.test-utils.ts";
import type { CreateSetup } from "@test/create.test-utils.ts";
import {
  contract,
  managedPath,
  prepareRepos,
  ternLog,
  useGithubOrigin,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

const LINE = "npm ci && npm test";

const WAIT = "wait 42 --until prompt --timeout 30";

let setup: CreateSetup;
let originShim: string;

const createFeature = (...flags: string[]) =>
  runCreate("--repo", setup.repo.dir, "--branch", "feature/x", ...flags);

describe("tern-wt create tabs and setup commands", () => {
  beforeAll(prepareRepos);

  beforeEach(async () => {
    setup = await setUpCreate();
    originShim = await useGithubOrigin();
    writeOptions(
      setup.sandbox,
      JSON.stringify({ setup: { "virtusize/aoyama": ["npm ci", "npm test"] } })
    );
    writeTernLs({ work: [setup.repo.dir] });
  });

  it("gives tab null and setup.typed false with --no-tab, and runs no tern", () => {
    expect(createFeature("--no-tab")).toStrictEqual(
      succeeded(
        contract("create-setup-no-tab", {
          branch: "feature/x",
          repo: setup.repo.dir,
          worktree: managedPath("feature-x"),
        })
      )
    );
    expect(ternLog()).toStrictEqual([]);
  });

  it("opens a new tab, waits for its prompt and types the setup line, and gives tab {session, block, opened}", () => {
    expect(createFeature()).toMatchObject(
      succeeded({
        setup: { line: LINE, typed: true },
        status: "created",
        tab: { block: 42, opened: true, session: "work" },
        warnings: [],
      })
    );
    expect(ternLog()).toStrictEqual([
      "ls --json",
      `new tab work --cwd ${managedPath("feature-x")} --json`,
      "rename 42 feature/x --json",
      WAIT,
      `run 42 ${LINE}`,
    ]);
  });

  it("focuses a tab that is open with opened false, and warns setup not run:", () => {
    writeTernLs({
      work: [setup.repo.dir, path.join(managedPath("feature-x"), "src")],
    });
    expect(createFeature()).toStrictEqual(
      succeeded(
        contract("create-setup-open-before", {
          repo: setup.repo.dir,
          worktree: managedPath("feature-x"),
        })
      )
    );
    expect(ternLog()).toStrictEqual(["ls --json", "focus 2 --json"]);
  });

  it.each([
    [
      "a reused worktree",
      () => {
        createFeature("--no-tab");
      },
      "reused",
    ],
    [
      "a repository without setup commands",
      () => {
        writeOptions(
          setup.sandbox,
          JSON.stringify({ setup: { "virtusize/aoyama": [] } })
        );
      },
      "created",
    ],
    [
      "a repository without a GitHub origin",
      () => {
        vi.stubEnv(
          "PATH",
          (process.env.PATH ?? "")
            .split(":")
            .filter((dir) => dir !== originShim)
            .join(":")
        );
      },
      "created",
    ],
  ])("gives setup null for %s", (_name, arrange, status) => {
    arrange();
    expect(createFeature()).toMatchObject(
      succeeded({ status, setup: null, tab: { opened: true } })
    );
    expect(
      ternLog().filter((line) => /^(?:run|wait) /u.test(line))
    ).toStrictEqual([]);
  });

  it.each([
    ["wait", "setup not run: fake tern: wait failed", { block: 42 }],
    ["run", "setup not run: fake tern: run failed", { block: 42 }],
    ["new", "tab not opened: fake tern: new failed", null],
  ])(
    "gives typed false and a warning when tern %s fails, and keeps the worktree",
    (verb, warning, tab) => {
      vi.stubEnv("FAKE_TERN_FAIL", verb);
      expect(createFeature()).toMatchObject(
        succeeded({
          tab,
          setup: { line: LINE, typed: false },
          status: "created",
          warnings: [warning],
        })
      );
      expect(existsSync(managedPath("feature-x"))).toBeTruthy();
    }
  );

  it("gives typed false and a warning when the tab shows no prompt in 30 s, and keeps the worktree", () => {
    vi.stubEnv("FAKE_TERN_WAIT_STATUS", "124");
    expect(createFeature()).toStrictEqual(
      succeeded(
        contract("create-setup-no-prompt", {
          repo: setup.repo.dir,
          worktree: managedPath("feature-x"),
        })
      )
    );
    expect(existsSync(managedPath("feature-x"))).toBeTruthy();
  });
});
