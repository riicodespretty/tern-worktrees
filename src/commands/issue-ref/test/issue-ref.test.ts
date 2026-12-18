import { describe, expect, it } from "vite-plus/test";

import { run as issueRef } from "@/commands/issue-ref/issue-ref.ts";

/** Standard input that holds `text`, and the count of its reads. */
interface Stdin {
  input: () => string;
  reads: () => number;
}

/**
 * Standard input that holds `text`. It counts each read.
 *
 * @param text - The text that standard input holds.
 * @returns The reader of standard input and the count of its reads.
 */
const stdinWith = (text: string): Stdin => {
  let reads = 0;

  return {
    input: () => {
      reads += 1;

      return text;
    },
    reads: () => reads,
  };
};

/**
 * Runs `issue-ref` with `args` and an empty standard input.
 *
 * @param args - The arguments of `issue-ref`.
 * @returns The output of `issue-ref`.
 */
const run = (args: string[]) => issueRef(args, stdinWith("").input);

describe("issue-ref command", () => {
  it("returns the repository in lowercase for an issue URL", () => {
    expect(
      run(["https://github.com/ACME/App/issues/42?tab=comments"])
    ).toStrictEqual({ ref: { kind: "issue", number: "42", repo: "acme/app" } });
  });

  it("recognizes a pull request URL", () => {
    expect(run(["https://github.com/acme/app/pull/7"])).toStrictEqual({
      ref: { kind: "pr", number: "7", repo: "acme/app" },
    });
  });

  it("gives no repository for a bare issue number", () => {
    expect(run(["--", "#342"])).toStrictEqual({
      ref: { kind: "issue", number: "342", repo: null },
    });
  });

  it.each([
    "text",
    "",
    "https://github.com/acme/app/issues/0",
    "https://github.com/acme/../issues/42",
  ])("returns null for the text %j", (text) => {
    expect(run([text])).toStrictEqual({ ref: null });
  });

  it.each(["-bad", "- item", "--secret-token-xyz"])(
    "reads the text %j after --",
    (text) => {
      expect(run(["--", text])).toStrictEqual({ ref: null });
    }
  );

  it.each([[], ["one", "two"], ["--stdin", "one"]])(
    "rejects the argument count of %j",
    (...args) => {
      expect(() => run(args)).toThrow(
        expect.objectContaining({
          code: "bad_args",
          message: "issue-ref needs one issue reference",
        })
      );
    }
  );

  it("reads the text on standard input with --stdin, so no process list shows it", () => {
    const stdin = stdinWith("https://github.com/ACME/App/issues/42");
    expect(issueRef(["--stdin"], stdin.input)).toStrictEqual({
      ref: { kind: "issue", number: "42", repo: "acme/app" },
    });
    expect(stdin.reads()).toBe(1);
  });

  it.each([
    [
      "https://github.com/acme/app/issues/3\n",
      { kind: "issue", number: "3", repo: "acme/app" },
    ],
    ["#7\r\n", { kind: "issue", number: "7", repo: null }],
  ])(
    "reads the reference in %j, as echo or a here-string sends it with --stdin",
    (text, ref) => {
      expect(issueRef(["--stdin"], stdinWith(text).input)).toStrictEqual({
        ref,
      });
    }
  );

  it("reads no standard input for a text on the command line", () => {
    const stdin = stdinWith("#7");
    expect(issueRef(["--", "#342"], stdin.input)).toStrictEqual({
      ref: { kind: "issue", number: "342", repo: null },
    });
    expect(stdin.reads()).toBe(0);
  });
});
