import path from "node:path";

import {
  failed,
  initRepo,
  runCli,
  succeeded,
  useCliSandbox,
} from "@test/blackbox.test-utils.ts";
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

  it("gives an empty list for no directory", async () => {
    await expect(runCli(["resolve"])).resolves.toStrictEqual(
      succeeded({ repos: [] })
    );
  });

  it("gives null fields for a directory in no repository, with dir as the text of the argument", async () => {
    const dir = `${tempDir("plain")}/./`;
    await expect(runCli(["resolve", dir])).resolves.toStrictEqual(
      succeeded({ repos: [noRepo(dir)] })
    );
  });

  it("gives the root and name of a repository with no GitHub origin, as in the contract fixture", async () => {
    const dir = await appRepo();
    await expect(runCli(["resolve", dir])).resolves.toStrictEqual(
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
    await expect(runCli(["resolve", dir])).resolves.toStrictEqual(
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
    await expect(runCli(["resolve", "~/app"])).resolves.toStrictEqual(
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
    await expect(
      runCli(["resolve", first, second, first])
    ).resolves.toStrictEqual(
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
    await expect(runCli(["resolve", checkout])).resolves.toStrictEqual(
      succeeded({
        repos: [
          { dir: checkout, name: "app", origin: null, owner: null, root: dir },
        ],
      })
    );
  });

  it("fails with ovnfs_failed when ovnfs ls fails", async () => {
    useOvnfs();
    vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
    await expect(runCli(["resolve", tempDir("plain")])).resolves.toStrictEqual(
      failed("ovnfs_failed", "fake ovnfs: ls failed")
    );
  });
});
