import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setImmediate } from "node:timers/promises";

import { useHome } from "@test/harness/repo.ts";
import { fakeTool } from "@test/harness/tools.ts";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  GRACE_MS,
  runningSet,
  run as serveRun,
} from "@/commands/serve/serve.ts";
import { detach, run as runProcess } from "@/core/proc/proc.ts";

const PLUGIN_TIMEOUT_MS = Number(
  /^local TIMEOUT_MS = (?<ms>\d+)$/mu.exec(
    readFileSync(
      path.resolve(import.meta.dirname, "../../../../lib/cli.luau"),
      "utf-8"
    )
  )?.groups?.ms
);

interface Answered {
  code: 0 | 1;
  stderr: string;
  stdout: string;
}

type StandIn = (
  argv: string[],
  input: () => string
) => Answered | Promise<Answered>;

interface StandInSlot {
  main: StandIn | null;
}

const standIn = vi.hoisted(() => {
  const holder: StandInSlot = { main: null };

  return holder;
});

vi.mock(import("@/cli/cli.ts"), async (importOriginal) => {
  const actual = await importOriginal();

  return {
    main: async (argv: string[], input: () => string) =>
      await (standIn.main ?? actual.main)(argv, input),
  };
});

const useStandIn = (main: StandIn) => {
  standIn.main = main;
  onTestFinished(() => {
    standIn.main = null;
  });
};

const BAD = '{"error":{"code":"bad_args","message":"serve: bad request"}}\n';

const ISSUE_7 = '{"ref":{"kind":"issue","number":"7","repo":null}}\n';

interface Reply {
  id: number | null;
  code: number;
  stdout: string;
  stderr: string;
}

const swap = (
  name: "exit" | "stdin" | "stdout",
  value:
    | NodeJS.ReadableStream
    | NodeJS.WritableStream
    | ((code?: number) => void)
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
    useStandIn((_argv, input) => ({
      code: 0,
      stderr: "",
      stdout: input(),
    }));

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

const pidIn = async (file: string) => {
  let text = "";

  await vi.waitFor(() => {
    text = readFileSync(file, "utf-8");

    expect(text).toMatch(/\n$/u);
  });

  return Number(text);
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

const stopAt = (file: string) => `echo $$ > ${file}; exec sleep 30`;

const graceSet = async () => {
  if (vi.getTimerCount() === 0) {
    await setImmediate();
    await graceSet();
  }
};

const startServe = () => {
  const input = new PassThrough();
  const out = new PassThrough();
  const lines: string[] = [];
  const exits: { code: number | undefined; written: string }[] = [];
  const dir = mkdtempSync(path.join(tmpdir(), "tern-wt-serve-"));

  swap("stdin", input);
  swap("stdout", out);
  swap("exit", (code?: number) => {
    exits.push({ code, written: lines.join("") });
  });
  out.on("data", (chunk: Buffer) => {
    lines.push(chunk.toString());
  });
  onTestFinished(() => {
    vi.useRealTimers();
    rmSync(dir, { force: true, recursive: true });
  });

  const serving = serveRun([]);

  const send = (id: number, argv: string[]) => {
    input.write(`${JSON.stringify({ argv, id })}\n`);
  };

  const endInput = async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    input.end();
    await graceSet();
  };

  return { dir, endInput, exits, lines, send, serving };
};

describe("serve after the end of its input", () => {
  it("ends the processes that its requests wait for and exits 124 when the grace ends, after the plugin timeout, and leaves detached processes", async () => {
    const { dir, endInput, exits, send, serving } = startServe();
    const stuckPid = path.join(dir, "stuck");
    const sweepPid = path.join(dir, "sweep");

    useStandIn(async ([name]) => {
      if (name === "sweep") {
        detach(["sh", "-c", stopAt(sweepPid)]);
      } else {
        await runProcess(["sh", "-c", stopAt(stuckPid)]);
      }

      return { code: 0, stderr: "", stdout: `${name}\n` };
    });
    send(1, ["sweep"]);
    const sweep = await pidIn(sweepPid);

    onTestFinished(() => {
      process.kill(sweep);
    });
    send(2, ["stuck"]);
    const stuck = await pidIn(stuckPid);

    await endInput();
    await vi.advanceTimersByTimeAsync(PLUGIN_TIMEOUT_MS);
    const atPluginTimeout = exits.length;

    await vi.advanceTimersByTimeAsync(GRACE_MS - PLUGIN_TIMEOUT_MS - 1);
    const early = exits.length;

    await vi.advanceTimersByTimeAsync(1);
    await serving;
    await vi.waitFor(() => {
      expect(alive(stuck)).toBeFalsy();
    });

    expect({ atPluginTimeout, early, exits }).toStrictEqual({
      atPluginTimeout: 0,
      early: 0,
      exits: [
        {
          code: 124,
          written: '{"id":1,"code":0,"stdout":"sweep\\n","stderr":""}\n',
        },
      ],
    });
    expect(alive(sweep)).toBeTruthy();
  });

  it("exits at once when its requests answer after the end of its input", async () => {
    const { endInput, exits, lines, send, serving } = startServe();
    const gate = new EventTarget();

    useStandIn(async () => {
      await once(gate, "open");

      return { code: 0, stderr: "", stdout: "late\n" };
    });
    send(1, ["late"]);
    await endInput();
    gate.dispatchEvent(new Event("open"));

    await expect(serving).resolves.toBeNull();
    expect({
      exits,
      timers: vi.getTimerCount(),
      written: lines.join(""),
    }).toStrictEqual({
      exits: [],
      timers: 0,
      written: '{"id":1,"code":0,"stdout":"late\\n","stderr":""}\n',
    });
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
