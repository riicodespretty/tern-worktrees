import { once } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";

import { useHome } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { runningSet, run as serveRun } from "@/commands/serve/serve.ts";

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
  const user = useHome();

  const serve = async (
    lines: string[],
    out = new PassThrough(),
    start: () => Promise<object | null> = async () => await user.cli("serve")
  ) => {
    swap("stdin", Readable.from(lines.map((line) => `${line}\n`)));
    swap("stdout", out);
    const chunks: string[] = [];
    out.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString());
    });

    const result = await start();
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

    const { replies } = await serve(
      ['{"id":1,"argv":["x"]}', '{"id":2,"argv":["x"],"input":"x"}'],
      new PassThrough(),
      async () => await serveRun([])
    );

    expect(replies).toStrictEqual([
      { code: 0, id: 1, stderr: "", stdout: "" },
      { code: 0, id: 2, stderr: "", stdout: "x" },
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

describe(runningSet, () => {
  it("keeps only the requests that run, so answered requests of an open input leave nothing", async () => {
    const running = runningSet();
    const gates = Array.from({ length: 3 }, () => new EventTarget());

    for (const gate of gates) {
      running.add(once(gate, "done"));
    }

    const added = running.size();
    gates[0].dispatchEvent(new Event("done"));
    gates[1].dispatchEvent(new Event("done"));
    await setImmediate();
    const open = running.size();
    gates[2].dispatchEvent(new Event("done"));
    await setImmediate();

    expect({ added, open, left: running.size() }).toStrictEqual({
      added: 3,
      left: 0,
      open: 1,
    });
  });
});
