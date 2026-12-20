import { mkdirSync } from "node:fs";
import path from "node:path";

import { contract, useRepo } from "@test/harness/repo.ts";
import { fakeTool, spawned } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

const failed = (code: string, message: string) => ({
  code: 1,
  json: { error: { code, message } },
  stderr: `${message}\n`,
});

const gitCalls = () => spawned().filter(([program]) => program === "git");

describe("resolve", () => {
  const repo = useRepo("plain");

  it("gives the contract fixture, a home path as passed, and one read for each distinct folder", async () => {
    const app = path.join(path.dirname(repo.root), "app");
    await repo.git("clone", "-q", repo.root, app);
    await expect(repo.cli("resolve", app)).resolves.toMatchObject({
      json: contract("resolve", { repo: app }),
    });
    vi.stubEnv("HOME", path.dirname(app));
    spawned().length = 0;
    const run = await repo.cli("resolve", "~/app", "~", "~/app");
    expect(run.json).toStrictEqual({
      repos: [
        { dir: "~/app", name: "app", origin: null, owner: null, root: app },
        { dir: "~", name: null, origin: null, owner: null, root: null },
        { dir: "~/app", name: "app", origin: null, owner: null, root: app },
      ],
    });
    expect(gitCalls()).toHaveLength(3);
  });

  it("gives a lowercase origin and keeps the letter case of the owner, and nothing without folders", async () => {
    await repo.git("remote", "add", "origin", "https://github.com/Me/App.git");
    await expect(repo.cli("resolve", repo.root)).resolves.toMatchObject({
      json: {
        repos: [
          { name: "repo", origin: "me/app", owner: "Me", root: repo.root },
        ],
      },
    });
    await expect(repo.cli("resolve")).resolves.toMatchObject({
      json: { repos: [] },
    });
    await expect(repo.cli("resolve", "--x")).resolves.toMatchObject({
      code: 1,
      json: { error: { code: "bad_args" } },
    });
  });
});

describe("repos, clone and new-repo", () => {
  const repo = useRepo("plain");
  const cloneRoot = () => path.join(repo.home, "Developer");

  const REPOS = [
    { description: "Main app", isPrivate: true, nameWithOwner: "me/aoyama" },
    { description: "", isPrivate: false, nameWithOwner: "me/other" },
  ];

  const fakeGh = (orgs: { status?: number; stdout?: string }, failing = "") =>
    fakeTool("gh", (args) => {
      if (args[0] === "api") {
        return { stdout: "me\n" };
      }

      if (args[0] === "org") {
        return orgs;
      }

      if (args[2] === failing) {
        return { status: 1, stderr: ` ${failing} down \n` };
      }

      return {
        stdout: JSON.stringify(
          args[2] === "me"
            ? REPOS
            : [
                {
                  description: "x",
                  isPrivate: false,
                  nameWithOwner: `${args[2]}/x`,
                },
              ]
        ),
      };
    });

  it("gives the contract fixture for a user with no orgs", async () => {
    const gh = fakeGh({ stdout: "" });
    await expect(repo.cli("repos")).resolves.toMatchObject({
      json: contract("repos", {}),
    });
    expect(gh.calls).toStrictEqual([
      ["api", "user", "--jq", ".login"],
      ["org", "list"],
      [
        "repo",
        "list",
        "me",
        "--limit",
        "200",
        "--json",
        "nameWithOwner,isPrivate,description",
      ],
    ]);
  });

  it("lists each org, marks a local clone, and drops an org whose list fails", async () => {
    fakeGh({ stdout: "acme\nbad\n" }, "bad");
    const local = path.join(cloneRoot(), "me", "aoyama");
    await repo.git("clone", "-q", repo.root, local);
    await repo.git(
      "-C",
      local,
      "remote",
      "set-url",
      "origin",
      "https://github.com/me/aoyama"
    );
    const run = await repo.cli("repos");
    expect(run.json).toStrictEqual({
      owners: ["me", "acme"],
      repos: [
        { ...REPOS[0], local },
        { ...REPOS[1], local: null },
        {
          description: "x",
          isPrivate: false,
          local: null,
          nameWithOwner: "acme/x",
        },
      ],
      warnings: ["repo list bad failed: bad down"],
    });
  });

  it("warns when gh cannot list the orgs, and runs no git for a name that is not owner and name", async () => {
    fakeTool("gh", (args) => {
      if (args[0] === "repo") {
        return {
          stdout:
            '[{"nameWithOwner":"bad","isPrivate":false,"description":""}]',
        };
      }

      return args[0] === "api"
        ? { stdout: "me" }
        : { status: 1, stderr: "no orgs\n", stdout: "ghost\n" };
    });
    await expect(repo.cli("repos")).resolves.toMatchObject({
      json: {
        owners: ["me"],
        repos: [{ local: null, nameWithOwner: "bad" }],
        warnings: ["org list failed: no orgs"],
      },
    });
    expect(gitCalls()).toStrictEqual([]);
  });

  it("fails with gh_failed when gh cannot read the login, and refuses a positional", async () => {
    const gh = fakeTool("gh", () => ({ status: 1, stderr: "logged out" }));
    await expect(repo.cli("repos")).resolves.toMatchObject(
      failed("gh_failed", "logged out")
    );
    await expect(repo.cli("repos", "me")).resolves.toMatchObject({
      code: 1,
      json: { error: { code: "bad_args" } },
    });
    expect(gh.calls).toHaveLength(1);
  });

  it("clones into the clone root, or reuses the clone", async () => {
    const root = path.join(cloneRoot(), "me", "app");

    const gh = fakeTool("gh", async (args) => {
      await repo.git("clone", "-q", repo.root, args[3]);
      await repo.git(
        "-C",
        args[3],
        "remote",
        "set-url",
        "origin",
        "https://github.com/me/app"
      );

      return {};
    });

    await expect(repo.cli("clone", "me/app")).resolves.toMatchObject({
      json: { cloned: true, root },
    });
    await expect(repo.cli("clone", "me/app")).resolves.toMatchObject({
      json: { cloned: false, root },
    });
    expect(gh.calls).toHaveLength(1);
    await expect(repo.cli("clone")).resolves.toMatchObject(
      failed("bad_args", "clone needs one <owner/name>")
    );
  });

  it.each(["private", "public"])(
    "creates a %s repository, then clones it",
    async (visibility) => {
      const gh = fakeTool("gh", (args) => {
        if (args[1] === "clone") {
          mkdirSync(args[3], { recursive: true });
        }

        return {};
      });

      await expect(
        repo.cli("new-repo", "me/app", "--visibility", visibility)
      ).resolves.toMatchObject({
        json: {
          nameWithOwner: "me/app",
          root: path.join(cloneRoot(), "me", "app"),
        },
      });
      expect(gh.calls[0]).toStrictEqual([
        "repo",
        "create",
        "me/app",
        `--${visibility}`,
        "--add-readme",
      ]);
    }
  );

  it("refuses a bad visibility and a taken path before it creates, and gives the gh error", async () => {
    const gh = fakeTool("gh", () => ({ status: 1, stderr: "name taken" }));
    await expect(
      repo.cli("new-repo", "me/app", "--visibility", "x")
    ).resolves.toMatchObject(
      failed("bad_args", "new-repo needs --visibility private or public")
    );
    await expect(
      repo.cli("new-repo", "--visibility", "public")
    ).resolves.toMatchObject(
      failed("bad_args", "new-repo needs one <owner/name>")
    );
    await expect(
      repo.cli("new-repo", "me/app", "--visibility", "public")
    ).resolves.toMatchObject(failed("gh_failed", "name taken"));
    const taken = path.join(cloneRoot(), "me", "app");
    mkdirSync(taken, { recursive: true });
    await expect(
      repo.cli("new-repo", "me/app", "--visibility", "public")
    ).resolves.toMatchObject(
      failed("path_conflict", `${taken} exists and is not a clone of me/app`)
    );
    expect(gh.calls).toHaveLength(1);
  });
});
