import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { text } from "node:stream/consumers";

import { REPO_DIR, spawnCli, useSandbox } from "@test/sandbox.test-utils.ts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

const NEEDS_ONE = "issue-ref needs one issue reference";

/**
 * The standard output of `issue-ref` for the reference `ref`.
 *
 * @param ref - The reference that `issue-ref` reads, or null.
 * @returns One JSON line with `ref`.
 */
const refLine = (
  ref: { kind: string; number: string; repo: string | null } | null
): string => `${JSON.stringify({ ref })}\n`;

/**
 * Runs `bin/tern-wt` with `args` and a standard input that stays open, so a process that reads it does not end.
 *
 * @param args - The arguments that `bin/tern-wt` gets.
 * @returns The exit status and standard output of the process.
 */
const spawnWithOpenStdin = async (args: string[]) => {
  const child = spawn(path.join(REPO_DIR, "bin", "tern-wt"), args, {
    stdio: ["pipe", "pipe", "ignore"],
  });

  const exited: Promise<unknown[]> = once(child, "exit");
  const stdout = await text(child.stdout);
  const [status] = await exited;

  child.stdin.end();

  return { status, stdout };
};

describe("tern-wt issue-ref", () => {
  beforeEach(() => {
    useSandbox();
  });

  it.each([
    [
      "an issue URL",
      "https://github.com/ACME/App/issues/42?tab=comments",
      { kind: "issue", number: "42", repo: "acme/app" },
    ],
    [
      "a pull request URL",
      "https://github.com/acme/app/pull/7",
      { kind: "pr", number: "7", repo: "acme/app" },
    ],
    ["a bare number", "342", { kind: "issue", number: "342", repo: null }],
    ["#n", "#342", { kind: "issue", number: "342", repo: null }],
  ])("prints the reference of %s as one JSON line", (_name, reference, ref) => {
    expect(spawnCli(["issue-ref", reference])).toStrictEqual({
      status: 0,
      stderr: "",
      stdout: refLine(ref),
    });
  });

  it.each(["-bad", "- item", "--secret-token-xyz"])(
    "reads the text %j that starts with - after --",
    (reference) => {
      expect(spawnCli(["issue-ref", "--", reference])).toStrictEqual({
        status: 0,
        stderr: "",
        stdout: refLine(null),
      });
    }
  );

  it.each([
    "text",
    "0",
    "#0",
    "https://github.com/acme/app/issues/0",
    "https://github.com/acme/../issues/42",
  ])("prints a null reference for the text %j", (reference) => {
    expect(spawnCli(["issue-ref", reference])).toStrictEqual({
      status: 0,
      stderr: "",
      stdout: refLine(null),
    });
  });

  it.each([
    [
      "https://github.com/acme/app/issues/3\n",
      { kind: "issue", number: "3", repo: "acme/app" },
    ],
    ["  #7\r\n", { kind: "issue", number: "7", repo: null }],
  ])(
    "reads the reference %j on standard input with --stdin, without white space and CRLF",
    (input, ref) => {
      expect(spawnCli(["issue-ref", "--stdin"], input)).toStrictEqual({
        status: 0,
        stderr: "",
        stdout: refLine(ref),
      });
    }
  );

  it("reads a text argument without standard input", async () => {
    await expect(
      spawnWithOpenStdin(["issue-ref", "--", "#342"])
    ).resolves.toStrictEqual({
      status: 0,
      stdout: refLine({ kind: "issue", number: "342", repo: null }),
    });
  });

  it("fails with bad_args that quotes an unknown flag", () => {
    const { status, stderr, stdout } = spawnCli(["issue-ref", "--nope"]);
    expect([status, JSON.parse(stdout)]).toMatchObject([
      1,
      { error: { code: "bad_args", message: stderr.trimEnd() } },
    ]);
    expect(stderr).toContain("'--nope'");
  });

  it.each([
    ["a text with --stdin", ["--stdin", "#1"]],
    ["no text", []],
    ["two texts", ["#1", "#2"]],
  ])("fails with bad_args for %s", (_name, args) => {
    expect(spawnCli(["issue-ref", ...args], "#1\n")).toStrictEqual({
      status: 1,
      stderr: `${NEEDS_ONE}\n`,
      stdout: `${JSON.stringify({ error: { code: "bad_args", message: NEEDS_ONE } })}\n`,
    });
  });
});
