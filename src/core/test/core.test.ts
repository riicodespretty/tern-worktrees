import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { useHome } from "@test/harness/repo.ts";
import { background, fakeTool, settle } from "@test/harness/tools.ts";
import { describe, expect, it, vi } from "vite-plus/test";

import { runPlan } from "@/core/plan.ts";
import type { Plan, Step } from "@/core/plan.ts";
import {
  CliError,
  allDone,
  detach,
  must,
  run,
  tool,
  warnOnCliError,
} from "@/core/proc/proc.ts";
import {
  nameWithOwner,
  parseGithubUrl,
  parseIssueRef,
  parseRepoRef,
  repoKey,
} from "@/core/repo-ref/repo-ref.ts";

const PACKAGE = path.resolve(import.meta.dirname, "..", "..", "..");

describe("proc", () => {
  const user = useHome();

  it.each([
    [
      "collects the status and both streams",
      ["sh", "-c", "printf out; printf err >&2; exit 3"],
      {},
      { status: 3, stderr: "err", stdout: "out" },
    ],
    [
      "gives no standard input, so a reader sees its end",
      ["cat"],
      {},
      { status: 0, stderr: "", stdout: "" },
    ],
    [
      "writes the input to standard input",
      ["cat"],
      { input: "a\nb\n" },
      { status: 0, stderr: "", stdout: "a\nb\n" },
    ],
    [
      "gives the status of a program that exits before it reads a large input",
      ["sh", "-c", "exit 5"],
      { input: "x".repeat(4_000_000) },
      { status: 5, stderr: "", stdout: "" },
    ],
    [
      "keeps a character whole when its bytes come in two writes",
      ["sh", "-c", String.raw`printf '\303'; sleep 0.05; printf '\251 ok'`],
      {},
      { status: 0, stderr: "", stdout: "é ok" },
    ],
    [
      "gives status 1 for a process that a signal stops",
      ["sh", "-c", "printf partial; kill -9 $$"],
      {},
      { status: 1, stderr: "", stdout: "partial" },
    ],
    [
      "gives status 127 for a program that does not start",
      ["/nonexistent/program"],
      {},
      {
        status: 127,
        stderr: "Error: spawn /nonexistent/program ENOENT",
        stdout: "",
      },
    ],
  ])("%s", async (_name, argv, opts, expected) => {
    await expect(run(argv, opts)).resolves.toStrictEqual(expected);
  });

  it("runs in the folder with the env vars on top of process.env", async () => {
    await expect(
      run(["sh", "-c", 'printf "%s %s %s" "$PWD" "$EXTRA" "$HOME"'], {
        cwd: user.home,
        env: { EXTRA: "yes" },
      })
    ).resolves.toMatchObject({ stdout: `${user.home} yes ${user.home}` });
  });

  it("gives the output of must, or throws its code with the trimmed stderr or the exit status", async () => {
    await expect(
      must(["sh", "-c", 'printf "$X"'], "git_failed", { env: { X: "ok" } })
    ).resolves.toBe("ok");
    await expect(
      must(["sh", "-c", 'echo "  bad thing  " >&2; exit 2'], "gh_failed")
    ).rejects.toStrictEqual(new CliError("gh_failed", "bad thing"));
    await expect(must(["sh", "-c", "exit 4"], "tern_failed")).rejects.toThrow(
      "sh exited 4"
    );
    expect(
      new CliError("path_conflict", "taken", { path: "/x" })
    ).toMatchObject({
      code: "path_conflict",
      extra: { path: "/x" },
      name: "CliError",
    });
  });

  it("binds run, must and ok to one program and its error code", async () => {
    const sh = tool("sh", "ovnfs_failed");

    await expect(
      sh.run(["-c", "printf $PWD"], { cwd: user.home })
    ).resolves.toStrictEqual({ status: 0, stderr: "", stdout: user.home });
    await expect(sh.must(["-c", "pwd"], { cwd: user.home })).resolves.toBe(
      `${user.home}\n`
    );
    await expect(sh.must(["-c", "exit 3"])).rejects.toStrictEqual(
      new CliError("ovnfs_failed", "sh exited 3")
    );
    await expect(
      Promise.all([sh.ok(["-c", "exit 0"]), sh.ok(["-c", "exit 1"])])
    ).resolves.toStrictEqual([true, false]);
  });

  it("turns a CliError into a warning and the fallback, gives the value of a success, and throws each other error", async () => {
    const warnings: string[] = [];
    const bug = new TypeError("bug");

    await expect(
      Promise.all([
        warnOnCliError(warnings, "a", 0, async () => await Promise.resolve(1)),
        warnOnCliError(
          warnings,
          "b",
          2,
          async () => await Promise.reject(new CliError("tern_failed", "down"))
        ),
      ])
    ).resolves.toStrictEqual([1, 2]);
    expect(warnings).toStrictEqual(["b: down"]);
    await expect(
      warnOnCliError(warnings, "c", 3, async () => await Promise.reject(bug))
    ).rejects.toBe(bug);
  });

  it.each([1, 2])(
    "runs at most 8 processes at the same time, round %i",
    async () => {
      const gate = new EventTarget();
      const opened = once(gate, "open");
      const eight = once(gate, "eight");

      const ps = fakeTool("ps", async () => {
        if (ps.calls.length === 8) {
          gate.dispatchEvent(new Event("eight"));
        }

        await opened;

        return {};
      });

      const runs = Promise.all(
        Array.from({ length: 10 }, async () => await run(["ps"]))
      );

      await eight;

      expect(ps.calls).toHaveLength(8);

      gate.dispatchEvent(new Event("open"));
      await runs;

      expect(ps.calls).toHaveLength(10);
    }
  );
});

const plan = (over: Partial<Plan<string>>) =>
  ({
    background: [],
    fallback: null,
    result: "r",
    steps: [],
    ...over,
  }) satisfies Plan<string>;

const step = (name: Step["tool"], args: string[]) =>
  ({ args, code: "git_failed", tool: name }) satisfies Step;

const fakeGh = () =>
  fakeTool("gh", ([verb, text]) =>
    verb === "fail" ? { status: 1, stderr: `  ${text}\n` } : {}
  );

const gh = (args: string[], code: Step["code"] = "gh_failed") =>
  ({ args, code, tool: "gh" }) satisfies Step;

const undone = (name: string, undo: string[]) => ({
  ...gh(["ok", name]),
  undo: { ...gh(undo), cwd: "/" },
});

const names = (calls: string[][]) => calls.map(([, name]) => name);

const retried = async (when: string, args: string[]) =>
  await runPlan(
    plan({ steps: [{ ...gh(["fail", "boom"]), retry: { args, when } }] })
  );

describe(runPlan, () => {
  const user = useHome();

  it("runs the steps in order in their folder, and starts nothing in the background", async () => {
    const { calls } = fakeGh();
    const git = step("git", ["config", "--file", "x.cfg", "a.b", "c"]);

    await expect(
      runPlan(
        plan({
          steps: [{ ...git, cwd: user.home }, gh(["ok", "a"]), gh(["ok", "b"])],
        })
      )
    ).resolves.toStrictEqual({ result: "r", used: "steps" });
    expect(readFileSync(path.join(user.home, "x.cfg"), "utf-8")).toContain(
      "\tb = c\n"
    );
    expect(names(calls)).toStrictEqual(["a", "b"]);
    expect(background()).toStrictEqual([]);
  });

  it("runs the fallback from the start when a step fails", async () => {
    const { calls } = fakeGh();

    await expect(
      runPlan(
        plan({
          fallback: [gh(["ok", "c"])],
          steps: [gh(["ok", "a"]), gh(["fail", "x"]), gh(["ok", "b"])],
        })
      )
    ).resolves.toStrictEqual({ result: "r", used: "fallback" });
    expect(names(calls)).toStrictEqual(["a", "x", "c"]);
  });

  it("undoes the steps before the failed one in their folder, last first, ignores undo failures, and then runs the fallback", async () => {
    const { calls, cwds } = fakeGh();

    await expect(
      runPlan(
        plan({
          fallback: [gh(["ok", "f"])],
          steps: [
            undone("a", ["ok", "undo a"]),
            gh(["ok", "n"]),
            undone("b", ["fail", "undo b"]),
            { ...gh(["fail", "x"]), undo: gh(["ok", "undo x"]) },
          ],
        })
      )
    ).resolves.toStrictEqual({ result: "r", used: "fallback" });
    expect(names(calls)).toStrictEqual([
      "a",
      "n",
      "b",
      "x",
      "undo b",
      "undo a",
      "f",
    ]);
    expect(cwds.slice(4, 6)).toStrictEqual(["/", "/"]);
  });

  it("undoes the steps of a failed fallback too", async () => {
    const { calls } = fakeGh();

    await expect(
      runPlan(
        plan({
          fallback: [undone("f", ["ok", "undo f"]), gh(["fail", "y"])],
          steps: [gh(["fail", "x"])],
        })
      )
    ).rejects.toThrow("y");
    expect(names(calls)).toStrictEqual(["x", "f", "y", "undo f"]);
  });

  it.each([
    ["a step with no fallback", false, "ovnfs_failed"],
    ["a step of the fallback", true, "git_failed"],
  ] as const)(
    "throws the code and trimmed stderr of %s, and starts no background step",
    async (_name, withFallback, code) => {
      fakeGh();

      const failure = runPlan(
        plan({
          background: [gh(["ok", "bg"])],
          fallback: withFallback ? [gh(["fail", "boom"], "git_failed")] : null,
          steps: [gh(["fail", "boom"], "ovnfs_failed")],
        })
      );

      await expect(failure).rejects.toStrictEqual(new CliError(code, "boom"));
      expect(background()).toStrictEqual([]);
    }
  );

  it("runs a failed step once more with the retry arguments when its stderr has the text", async () => {
    const { calls } = fakeGh();

    await expect(retried("boom", ["ok", "r"])).resolves.toMatchObject({
      used: "steps",
    });
    expect(names(calls)).toStrictEqual(["boom", "r"]);
  });

  it.each([
    [
      "a step whose stderr lacks the text, with its own failure",
      "other",
      ["ok", "r"],
      ["boom"],
      "boom",
    ],
    [
      "a failed retry, with the failure of the retry",
      "boom",
      ["fail", "again"],
      ["boom", "again"],
      "again",
    ],
  ])("fails %s", async (_name, when, args, called, error) => {
    const { calls } = fakeGh();

    await expect(retried(when, args)).rejects.toStrictEqual(
      new CliError("gh_failed", error)
    );
    expect(names(calls)).toStrictEqual(called);
  });

  it("runs ovnfs from its env var, and gh or a missing ovnfs by name", async () => {
    const script = path.join(user.home, "tool");
    writeFileSync(script, '#!/bin/sh\necho "$@" >> "$HOME/args"\n', {
      mode: 0o755,
    });
    const named = ["gh", "ovnfs"] as const;
    const fakes = named.map((name) => fakeTool(name, () => ({})));
    vi.stubEnv("TERN_WT_OVNFS", script);
    await runPlan(plan({ steps: [step("ovnfs", ["a"])] }));
    vi.stubEnv("TERN_WT_OVNFS", path.join(user.home, "missing"));
    await runPlan(plan({ steps: named.map((name) => step(name, [name])) }));

    expect(readFileSync(path.join(user.home, "args"), "utf-8")).toBe("a\n");
    expect(fakes.map((fake) => fake.calls)).toStrictEqual(
      named.map((name) => [[name]])
    );
  });

  it("starts the background steps in one detached shell, and a failed one stops none after it", async () => {
    const missing = path.join(user.home, "missing");
    const file = path.join(user.home, "x.cfg");
    const warm = { ...step("tern-wt", ["warm"]), cwd: missing };
    const quoted = step("git", ["config", "--file", file, "x.y", "it's"]);

    await runPlan(plan({ background: [warm, quoted] }));

    expect(background()).toStrictEqual([
      [
        "sh",
        "-c",
        `(cd '${missing}' && '${PACKAGE}/bin/tern-wt' 'warm'); ('git' 'config' '--file' '${file}' 'x.y' 'it'\\''s')`,
      ],
    ]);

    await settle();

    expect(readFileSync(file, "utf-8")).toContain("\ty = it's\n");
  });
});

describe(allDone, () => {
  it("gives the values in order, and throws the first rejection in list order only once each promise settled", async () => {
    const gate = new EventTarget();

    const gated = (async () => {
      await once(gate, "open");

      return "late";
    })();

    await expect(allDone([Promise.resolve("a"), 1])).resolves.toStrictEqual([
      "a",
      1,
    ]);

    const failing = allDone([
      gated,
      Promise.reject(new Error("first")),
      Promise.reject(new Error("second")),
    ]);

    await expect(
      Promise.race([failing, Promise.resolve("pending")])
    ).resolves.toBe("pending");

    gate.dispatchEvent(new Event("open"));

    await expect(failing).rejects.toThrow("first");
  });
});

describe(detach, () => {
  it("starts a process that runs on its own, and never blocks on a full output pipe", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tern-wt-detach-"));
    const file = path.join(dir, "done");
    detach([
      "sh",
      "-c",
      'head -c 1048576 /dev/zero; head -c 1048576 /dev/zero >&2; echo ok > "$0"',
      file,
    ]);
    await vi.waitFor(() => {
      expect(readFileSync(file, "utf-8")).toBe("ok\n");
    });
    rmSync(dir, { recursive: true });
  });
});

describe("repo-ref", () => {
  it("names a repository with its owner, and keys it in lowercase", () => {
    const ref = { name: "Hello-World", owner: "OctoCat" };

    expect([nameWithOwner(ref), repoKey(ref)]).toStrictEqual([
      "OctoCat/Hello-World",
      "octocat/hello-world",
    ]);
  });

  it.each([
    ["o/n", "n", "o"],
    ["my.org/a_b-c.d", "a_b-c.d", "my.org"],
    ["o/.x", ".x", "o"],
  ])("reads the name with owner %j", (text, name, owner) => {
    expect(parseRepoRef(text)).toStrictEqual({ name, owner });
  });

  it.each(["o", "o/n/x", "-o/n", "o/..", "o/.", "o/-n", "", " o/n"])(
    "refuses the name with owner %j",
    (text) => {
      expect(parseRepoRef(text)).toBeNull();
    }
  );

  it.each(["git@github.com:o/n.git", "https://github.com/o/n"])(
    "reads the GitHub remote URL %j",
    (url) => {
      expect(parseGithubUrl(url)).toStrictEqual({ name: "n", owner: "o" });
    }
  );

  it.each([
    "https://gitlab.com/o/n.git",
    "https://github.com/o/n/extra",
    "xgit@github.com:o/n",
    "git@github.com:o/n.git.bak/x",
    "",
  ])("refuses the remote URL %j", (url) => {
    expect(parseGithubUrl(url)).toBeNull();
  });

  const repoRef = { name: "hello-world", owner: "octocat" };

  it.each([
    ["342", { kind: "issue", number: "342", repo: null }],
    ["#342", { kind: "issue", number: "342", repo: null }],
    [
      "https://github.com/octocat/hello-world/issues/342/comments?a=b#c",
      { kind: "issue", number: "342", repo: repoRef },
    ],
    [
      "https://github.com/octocat/hello-world/pull/342/files?diff=split#top",
      { kind: "pr", number: "342", repo: repoRef },
    ],
  ])("reads the issue reference %j", (text, expected) => {
    expect(parseIssueRef(text)).toStrictEqual(expected);
  });

  it.each([
    "",
    "0",
    "#0",
    "-1",
    "3.42",
    "342text",
    "x342",
    // oxlint-disable-next-line sonarjs/no-clear-text-protocols -- the parser must refuse this reference.
    "http://github.com/o/r/issues/342",
    "https://gitlab.com/o/r/issues/342",
    "garbagehttps://github.com/o/r/issues/342",
    "https://github.com/o/r/issues/0",
    "https://github.com/o/r/issues/342text",
    "https://github.com/o/r/issues/",
    "https://github.com/o/r/pulls/342",
    "https://github.com/o/../issues/342",
    "https://github.com/o/r/issues/342.evil",
  ])("refuses the issue reference %j", (text) => {
    expect(parseIssueRef(text)).toBeNull();
  });
});
