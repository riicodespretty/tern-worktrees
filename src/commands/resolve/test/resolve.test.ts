import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  contract,
  git,
  logGitCalls,
  ovnfsLog,
  prepareRepos,
  readLog,
  tempDir,
  tmpRepo,
  useOmp,
  useOvnfs,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { Sandbox } from "@test/sandbox.test-utils.ts";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { cliJson } from "@/cli/test/cli.test-utils.ts";
import { run } from "@/commands/resolve/resolve.ts";

describe("resolve command", () => {
  beforeAll(prepareRepos);

  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = useSandbox();
  });

  describe(run, () => {
    it("resolves a repo dir, a worktree dir and a plain dir", async () => {
      const repo = await tmpRepo("aoyama");
      await git(
        repo.dir,
        "remote",
        "set-url",
        "origin",
        "git@github.com:virtusize/aoyama.git"
      );
      const worktree = path.join(tempDir("wt"), "feature-x");
      await git(
        repo.dir,
        "worktree",
        "add",
        "--quiet",
        "-b",
        "feature/x",
        worktree
      );
      const local = await tmpRepo("local");
      const plain = tempDir("plain");
      await expect(
        run([repo.dir, worktree, plain, local.dir, repo.dir])
      ).resolves.toStrictEqual({
        repos: [
          {
            dir: repo.dir,
            name: "aoyama",
            origin: "virtusize/aoyama",
            owner: "virtusize",
            root: repo.dir,
          },
          {
            dir: worktree,
            name: "aoyama",
            origin: "virtusize/aoyama",
            owner: "virtusize",
            root: repo.dir,
          },
          { dir: plain, name: null, origin: null, owner: null, root: null },
          {
            dir: local.dir,
            name: "local",
            origin: null,
            owner: null,
            root: local.dir,
          },
          {
            dir: repo.dir,
            name: "aoyama",
            origin: "virtusize/aoyama",
            owner: "virtusize",
            root: repo.dir,
          },
        ],
      });
    });

    it("gives a lowercase origin and keeps the letter case of the owner", async () => {
      const repo = await tmpRepo("app");
      await git(
        repo.dir,
        "remote",
        "set-url",
        "origin",
        "https://github.com/Acme/App.git"
      );
      await expect(run([repo.dir])).resolves.toMatchObject({
        repos: [{ origin: "acme/app", owner: "Acme" }],
      });
    });

    it("answers resolve through the CLI main function with the contract fixture", async () => {
      const repo = await tmpRepo("app");
      await expect(cliJson(["resolve", repo.dir])).resolves.toStrictEqual(
        contract("resolve", { repo: repo.dir })
      );
    });

    it("resolves a dir that starts with ~/ and gives it back as passed", async () => {
      const repo = await tmpRepo("app");
      vi.stubEnv("HOME", path.dirname(repo.dir));
      await expect(run(["~/app"])).resolves.toStrictEqual({
        repos: [
          {
            dir: "~/app",
            name: "app",
            origin: null,
            owner: null,
            root: repo.dir,
          },
        ],
      });
    });

    it("resolves ~ alone as the home directory", async () => {
      const repo = await tmpRepo("app");
      vi.stubEnv("HOME", repo.dir);
      await expect(run(["~"])).resolves.toStrictEqual({
        repos: [
          { dir: "~", name: "app", origin: null, owner: null, root: repo.dir },
        ],
      });
    });

    it("runs git once per distinct dir", async () => {
      const log = await logGitCalls();
      const plain = tempDir("plain");
      await run([plain, plain, plain]);
      expect(readLog(log)).toHaveLength(1);
    });

    it("gives an empty list without dirs", async () => {
      await expect(run([])).resolves.toStrictEqual({ repos: [] });
    });

    it("rejects options", async () => {
      await expect(run(["--nope"])).rejects.toMatchObject({
        code: "ERR_PARSE_ARGS_UNKNOWN_OPTION",
      });
    });
  });

  describe("with ovnfs checkouts", () => {
    it("gives the main checkout for a folder in a checkout, in a checkout of an omp-owned worktree and in a checkout of a checkout, with one ovnfs ls", async () => {
      const repo = await tmpRepo("aoyama");
      await git(
        repo.dir,
        "remote",
        "set-url",
        "origin",
        "git@github.com:virtusize/aoyama.git"
      );
      const base = tempDir("omp-wt");
      useOmp({ base, clone: false });
      const ompOwned = path.join(base, "7-abc1234");
      await git(repo.dir, "worktree", "add", "--quiet", "-b", "pr-7", ompOwned);
      const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
      mkdirSync(path.join(checkout, "src"));
      const ofOmpOwned = await addFakeCheckout(ompOwned, "7-abc1234-c");
      const ofCheckout = await addFakeCheckout(checkout, "aoyama-b-d");
      useOvnfs();
      const before = ovnfsLog().length;
      const dirs = [path.join(checkout, "src"), ofOmpOwned, ofCheckout];
      await expect(run(dirs)).resolves.toStrictEqual({
        repos: dirs.map((dir) => ({
          dir,
          name: "aoyama",
          origin: "virtusize/aoyama",
          owner: "virtusize",
          root: repo.dir,
        })),
      });
      expect(ovnfsLog().slice(before)).toStrictEqual(["ls --json"]);
    });

    it("gives no root for a checkout whose source is gone", async () => {
      const gone = await tmpRepo("gone");
      const checkout = await addFakeCheckout(gone.dir, "gone-b");
      rmSync(gone.dir, { force: true, recursive: true });
      useOvnfs();
      await expect(run([checkout])).resolves.toStrictEqual({
        repos: [
          { dir: checkout, name: null, origin: null, owner: null, root: null },
        ],
      });
    });

    it('starts no ovnfs process with "checkout": "linked", and resolves a checkout as a repository of its own', async () => {
      const repo = await tmpRepo("aoyama");
      const checkout = await addFakeCheckout(repo.dir, "aoyama-b");
      useOvnfs();
      writeFileSync(
        path.join(sandbox.pluginData, "config.json"),
        JSON.stringify({ checkout: "linked" })
      );
      const before = ovnfsLog().length;
      await expect(run([checkout])).resolves.toStrictEqual({
        repos: [
          {
            dir: checkout,
            name: "aoyama-b",
            origin: null,
            owner: null,
            root: checkout,
          },
        ],
      });
      expect(ovnfsLog().slice(before)).toStrictEqual([]);
    });

    it("fails with ovnfs_failed when ovnfs ls fails", async () => {
      useOvnfs();
      vi.stubEnv("FAKE_OVNFS_FAIL", "ls");
      await expect(run([tempDir("plain")])).rejects.toMatchObject({
        code: "ovnfs_failed",
        message: "fake ovnfs: ls failed",
      });
    });
  });
});
