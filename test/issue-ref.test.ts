import { describe, expect, it, vi } from "vite-plus/test";

import { run } from "@/commands/issue-ref/issue-ref.ts";

/** The text that standard input holds for `issue-ref --stdin`, and the arguments of each read of it. */
const stdin = vi.hoisted(() => {
  const reads: unknown[][] = [];

  return { reads, text: "" };
});

vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();

  // SAFETY: the mock gets the arguments of `readFileSync` and gives a string, as the call with an encoding does.
  const readFileSync = ((...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] !== 0) {
      return fs.readFileSync(...args);
    }

    stdin.reads.push(args);

    return stdin.text;
  }) as typeof fs.readFileSync;

  return { ...fs, readFileSync };
});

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
    stdin.reads = [];
    stdin.text = "https://github.com/ACME/App/issues/42";
    expect(run(["--stdin"])).toStrictEqual({
      ref: { kind: "issue", number: "42", repo: "acme/app" },
    });
    expect(stdin.reads).toStrictEqual([[0, "utf-8"]]);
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
      stdin.text = text;
      expect(run(["--stdin"])).toStrictEqual({ ref });
    }
  );

  it("reads no standard input for a text on the command line", () => {
    stdin.reads = [];
    run(["--", "#342"]);
    expect(stdin.reads).toStrictEqual([]);
  });
});
