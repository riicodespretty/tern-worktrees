import path from "node:path";

import {
  failed,
  initRepo,
  runCli,
  succeeded,
  useCliSandbox,
} from "@test/cli-small.test-utils.ts";
import {
  addFakeCheckout,
  contract,
  git,
  logGitCalls,
  readLog,
  tempDir,
  useOvnfs,
} from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const noRepo = (dir: string) => ({
  dir,
  name: null,
  origin: null,
  owner: null,
  root: null,
});

const appRepo = async (origin?: string) => {
  const dir = path.join(tempDir("repo"), "app");
  await initRepo(dir, origin);

  return dir;
};

let home: string;

describe("tern-wt resolve", () => {
  beforeEach(() => {
    ({ home } = useCliSandbox());
  });

  it("gives an empty list for no directory", () => {
    expect(runCli(["resolve"])).toStrictEqual(succeeded({ repos: [] }));
  });

  it("gives null fields for a directory in no repository, with dir as the text of the argument", () => {
    const dir = `${tempDir("plain")}/./`;
    expect(runCli(["resolve", dir])).toStrictEqual(
      succeeded({ repos: [noRepo(dir)] })
    );
  });

  it("gives the root and name of a repository with no GitHub origin, as in the contract fixture", async () => {
    const dir = await appRepo();
    expect(runCli(["resolve", dir])).toStrictEqual(
      succeeded(contract("resolve", { repo: dir }))
    );
  });

  it.each([
    [
      "a lowercase origin and the owner with its case for a GitHub origin",
      "git@github.com:ACME/App.git",
      "acme/app",
      "ACME",
    ],
    [
      "a null origin and owner for an origin that is not GitHub",
      "https://gitlab.com/acme/app.git",
      null,
      null,
    ],
  ])("gives %s", async (_label, url, githubOrigin, githubOwner) => {
    const dir = await appRepo(url);
    expect(runCli(["resolve", dir])).toStrictEqual(
      succeeded({
        repos: [
          {
            dir,
            name: "app",
            origin: githubOrigin,
            owner: githubOwner,
            root: dir,
          },
        ],
      })
    );
  });

  it("resolves a leading ~ as $HOME and gives the text as passed", async () => {
    const dir = path.join(home, "app");
    await initRepo(dir);
    expect(runCli(["resolve", "~/app"])).toStrictEqual(
      succeeded({
        repos: [
          { dir: "~/app", name: "app", origin: null, owner: null, root: dir },
        ],
      })
    );
  });

  it("resolves a directory given 2 times one time and keeps the order", async () => {
    const log = await logGitCalls();
    const first = tempDir("first");
    const second = tempDir("second");
    expect(runCli(["resolve", first, second, first])).toStrictEqual(
      succeeded({ repos: [noRepo(first), noRepo(second), noRepo(first)] })
    );
    expect(
      [first, second].map(
        (dir) => readLog(log).filter((line) => line.includes(dir)).length
      )
    ).toStrictEqual([1, 1]);
  });

  it("gives the main checkout as root for a directory in an ovnfs checkout", async () => {
    const dir = await appRepo();
    await git(dir, "commit", "--quiet", "--allow-empty", "-m", "initial");
    const checkout = await addFakeCheckout(dir, "app-b");
    useOvnfs();
    expect(runCli(["resolve", checkout])).toStrictEqual(
      succeeded({
        repos: [
          { dir: checkout, name: "app", origin: null, owner: null, root: dir },
        ],
      })
    );
  });

  it("fails with ovnfs_failed when ovnfs ls fails", () => {
    useOvnfs();
    vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
    expect(runCli(["resolve", tempDir("plain")])).toStrictEqual(
      failed("ovnfs_failed", "fake ovnfs: ls failed")
    );
  });
});
