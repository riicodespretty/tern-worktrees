import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { copyTemplate, useHome, useRepo } from "./repo.ts";
import {
  background,
  failGit,
  fakeOvnfs,
  fakeTool,
  settle,
  spawned,
} from "./tools.ts";

// oxlint-disable-next-line typescript/strict-void-return -- promisify takes the callback API of execFile.
const execFileAsync = promisify(execFile);

const NEW_ARGS = ["--name", "repo-x", "--rev", "HEAD"];

const run = async (argv: string[]) => {
  const [command, ...args] = argv;
  const child = spawn(command, args);
  child.stdin.end();

  const [stdout] = await Promise.all([
    text(child.stdout),
    once(child, "close"),
  ]);

  return { status: child.exitCode, stdout };
};

describe(useRepo, () => {
  const repo = useRepo("plain");
  const seen: string[] = [];

  it.each([1, 2])("gives test %i its own copy", async () => {
    expect(seen).not.toContain(repo.root);
    seen.push(repo.root);
    expect(existsSync(path.join(repo.root, "new.txt"))).toBeFalsy();
    writeFileSync(path.join(repo.root, "new.txt"), "x");
    await expect(repo.git("status", "--porcelain")).resolves.toBe(
      "?? new.txt\n"
    );
    expect(process.env.HOME).toBe(repo.home);
  });

  it("runs the CLI in this process", async () => {
    const { code, stdout } = await repo.cli("help");

    expect(code).toBe(0);
    expect(stdout).toContain("create");
  });

  it("records the arguments and folder of a faked gh", async () => {
    const gh = fakeTool("gh", () => ({ stdout: "ok\n" }));

    await expect(run(["gh", "pr", "list"])).resolves.toStrictEqual({
      status: 0,
      stdout: "ok\n",
    });
    expect(gh.calls).toStrictEqual([["pr", "list"]]);
    expect(gh.cwds).toStrictEqual([process.cwd()]);
  });

  it("gives the CLI a standard input", async () => {
    const { json } = await repo.cliWith("#12\n", "issue-ref", "--stdin");

    expect(json).toStrictEqual({
      ref: { kind: "issue", number: "12", repo: null },
    });
  });

  it("holds a detached process until settle runs it with stubs on PATH", async () => {
    const out = path.join(repo.home, "out.txt");
    const script = `tern-wt help > ${out}; gh 2>/dev/null; echo $? >> ${out}`;
    spawn("/bin/sh", ["-c", script], {
      detached: true,
      stdio: "ignore",
    }).unref();

    expect(background()).toStrictEqual([["/bin/sh", "-c", script]]);
    expect(existsSync(out)).toBeFalsy();

    await settle();

    expect(readFileSync(out, "utf-8")).toMatch(/create[\s\S]*\n127\n$/u);
  });

  it("ends a tool with no fake with status 127", async () => {
    const result = await run(["tern", "list"]);

    expect(result.status).toBe(127);
  });

  it.each([
    ["https://github.com/me/repo.git", "transport 'https' not allowed"],
    ["git@github.com:me/repo.git", "Could not read from remote repository"],
  ])("refuses the network remote %s at once", async (url, refusal) => {
    await expect(repo.git("ls-remote", url)).rejects.toThrow(refusal);
  });

  it("turns a failed git call into a git_failed envelope", async () => {
    failGit((args) => args.includes("for-each-ref"), "fatal: boom");

    const { code, json, stderr } = await repo.cli(
      "branches",
      "--repo",
      repo.root,
      "--offline"
    );

    expect(code).toBe(1);
    expect(json).toMatchObject({ error: { code: "git_failed" } });
    expect(stderr).toContain("boom");
    expect(spawned()).toContainEqual(expect.arrayContaining(["for-each-ref"]));
  });
});

describe(useHome, () => {
  const home = useHome();
  const seen: string[] = [];

  it.each([1, 2])("gives test %i its own home with no repository", () => {
    expect(seen).not.toContain(home.home);
    seen.push(home.home);
    expect(readdirSync(path.dirname(home.home))).toStrictEqual(["home"]);
    expect(
      [process.env.HOME, process.env.TERN_PLUGIN_DATA].map(String)
    ).toStrictEqual([home.home, path.join(home.home, "plugin-data")]);
    home.config({ teardown: "worktree" });
  });

  it("runs the CLI against its options file, and fakes tools", async () => {
    home.config({ teardown: "all" });
    fakeTool("omp", () => ({ stdout: "{}" }));

    await expect(home.cli("config")).resolves.toMatchObject({
      code: 1,
      json: { error: { code: "config_invalid" } },
    });
    expect(process.env.TERN_WT_OMP).toMatch(/\/stubs\/omp$/u);
    await expect(run(["tern"])).resolves.toMatchObject({ status: 127 });
  });
});

describe(fakeOvnfs, () => {
  const repo = useRepo("checkout");

  it("lists the checkout of the template and makes a new one", async () => {
    fakeOvnfs(repo);
    const ovnfs = process.env.TERN_WT_OVNFS ?? "";
    const listed = await run([ovnfs, "ls", "--json"]);

    expect(JSON.parse(listed.stdout)).toMatchObject({
      checkouts: [{ name: "repo-feature", source: repo.root }],
    });

    const made = await run([ovnfs, "new", repo.root, ...NEW_ARGS]);

    expect(existsSync(path.join(made.stdout.trim(), "README.md"))).toBeTruthy();
  });
});

describe(copyTemplate, () => {
  it.concurrent.each([1, 2])(
    "gives row %i an env for bin/tern-wt",
    async () => {
      const copy = await copyTemplate("origin");
      const env = { ...process.env, ...copy.env };
      const { stdout } = await execFileAsync("tern-wt", ["help"], { env });

      expect(stdout).toContain("create");
      expect(env.HOME).toBe(copy.home);
    }
  );

  it("unsets the env vars that can leak the user's config", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", "/elsewhere");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { env } = await copyTemplate("plain");

    expect(Object.entries(env)).toContainEqual(["XDG_CONFIG_HOME", undefined]);
  });
});

describe("with no useRepo", () => {
  it("runs a fake tool name for real", async () => {
    const result = await run(["pgrep", "-x", "no-such-process-name"]);

    expect(result.status).toBe(1);
  });
});
