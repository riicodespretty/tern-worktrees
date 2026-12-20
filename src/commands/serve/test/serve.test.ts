import { once } from "node:events";
import { PassThrough, Readable } from "node:stream";

import { useRepo } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { run as serveRun } from "@/commands/serve/serve.ts";

const echo = vi.hoisted(() => ({ on: false }));

vi.mock(import("@/cli/cli.ts"), async (importOriginal) => {
  const actual = await importOriginal();

  return {
    main: async (argv: string[], input: () => string) =>
      echo.on
        ? { code: 0 as const, stderr: "", stdout: input() }
        : await actual.main(argv, input),
  };
});

const BAD = '{"error":{"code":"bad_args","message":"serve: bad request"}}\n';

const ISSUE_7 = '{"ref":{"kind":"issue","number":"7","repo":null}}\n';

interface Reply {
  id: number | null;
  code: number;
  stdout: string;
  stderr: string;
}

const swap = (
  name: "stdin" | "stdout",
  value: NodeJS.ReadableStream | NodeJS.WritableStream
) => {
  const real = Object.getOwnPropertyDescriptor(process, name);
  Object.defineProperty(process, name, { configurable: true, value });
  onTestFinished(() => {
    Object.defineProperty(process, name, real ?? {});
  });
};

describe("serve", () => {
  const repo = useRepo("plain");

  const serve = async (lines: string[], out = new PassThrough()) => {
    swap("stdin", Readable.from(lines.map((line) => `${line}\n`)));
    swap("stdout", out);
    const chunks: string[] = [];
    out.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString());
    });

    const result = await repo.cli("serve");
    const written = chunks.join("").split("\n").filter(Boolean);

    // SAFETY: `serve` writes one reply object on each line.
    return {
      replies: written.map((line) => JSON.parse(line) as Reply),
      result,
    };
  };

  it("answers each request line with the output of the command, and ends with the input", async () => {
    const { replies, result } = await serve([
      '{"id":1,"argv":["issue-ref","--stdin"],"input":"#7"}',
      '{"id":2,"argv":["nope"]}',
      '{"id":3,"argv":["issue-ref","--stdin"],"input":5}',
      "not json",
      "[1]",
      '{"id":"4","argv":["help"]}',
      '{"id":5}',
      '{"id":6,"argv":["help",7]}',
      '{"id":7,"argv":["serve"]}',
    ]);

    expect(result).toStrictEqual({
      code: 0,
      json: null,
      stderr: "",
      stdout: "",
    });
    expect(replies.toSorted((a, b) => (a.id ?? 0) - (b.id ?? 0))).toStrictEqual(
      [
        ...Array.from({ length: 3 }, () => ({
          code: 1,
          id: null,
          stderr: "",
          stdout: BAD,
        })),
        { code: 0, id: 1, stderr: "", stdout: ISSUE_7 },
        {
          code: 1,
          id: 2,
          stderr: "unknown command nope\n",
          stdout:
            '{"error":{"code":"bad_args","message":"unknown command nope"}}\n',
        },
        { code: 0, id: 3, stderr: "", stdout: '{"ref":null}\n' },
        { code: 1, id: 5, stderr: "", stdout: BAD },
        { code: 1, id: 6, stderr: "", stdout: BAD },
        { code: 1, id: 7, stderr: "", stdout: BAD },
      ]
    );
  });

  it("gives each command the input of its request, or an empty text", async () => {
    echo.on = true;
    onTestFinished(() => {
      echo.on = false;
    });
    const out = new PassThrough();
    swap(
      "stdin",
      Readable.from([
        '{"id":1,"argv":["x"]}\n',
        '{"id":2,"argv":["x"],"input":"x"}\n',
      ])
    );
    swap("stdout", out);
    const chunks: string[] = [];
    out.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString());
    });
    await serveRun([]);
    expect(chunks.join("").split("\n")).toStrictEqual([
      '{"id":1,"code":0,"stdout":"","stderr":""}',
      '{"id":2,"code":0,"stdout":"x","stderr":""}',
      "",
    ]);
  });

  it("answers a request while an earlier one still runs", async () => {
    const out = new PassThrough();
    const firstReply = once(out, "data");
    fakeTool("gh", async () => {
      await firstReply;

      return { status: 1, stderr: "no auth" };
    });

    const { replies } = await serve(
      [
        '{"id":1,"argv":["clone","me/app"]}',
        '{"id":2,"argv":["issue-ref","#7"]}',
      ],
      out
    );

    expect(replies.map(({ id }) => id)).toStrictEqual([2, 1]);
  });
});
