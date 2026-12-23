import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { main } from "@/cli/cli.ts";
import {
  endWhen,
  isJsonObject,
  isString,
  isStringList,
} from "@/core/proc/proc.ts";

interface Request {
  id?: unknown;
  argv?: unknown;
  input?: unknown;
}

const BAD_REQUEST = `${JSON.stringify({ error: { code: "bad_args", message: "serve: bad request" } })}\n`;

/**
 * How long `serve` waits, after its standard input ends, for the requests it holds: 5 s more than the 120 s after which the plugin
 * drops a call (`TIMEOUT_MS` of `lib/cli.luau`). The plugin sent each held request before the input stopped, so each call that waits
 * for one has failed before the cut, and the exit of the child cannot run such a call again as one process just before its own timer
 * fails it. Local work past its point of no return, for example a `remove` past its trash move, has this time to complete.
 */
export const GRACE_MS = 125_000;

const CUT_STATUS = 124;

const parse = (line: string) => {
  try {
    const value: unknown = JSON.parse(line);

    // SAFETY: each field of `Request` is optional and `unknown`, so each JSON object is one.
    return isJsonObject(value) ? (value as Request) : {};
  } catch {
    return {};
  }
};

const answer = async (line: string, dispatch: typeof main) => {
  const { argv, id, input } = parse(line);
  // SAFETY: a safe integer is a number.
  const known = Number.isSafeInteger(id) ? (id as number) : null;

  if (known === null || !isStringList(argv) || argv[0] === "serve") {
    return { code: 1, id: known, stderr: "", stdout: BAD_REQUEST };
  }

  const result = await dispatch(argv, () => (isString(input) ? input : ""));

  return { id: known, ...result };
};

const respond = async (line: string, dispatch: typeof main) => {
  const reply = await answer(line, dispatch);
  process.stdout.write(
    `${JSON.stringify(reply, ["id", "code", "stdout", "stderr"])}\n`
  );
};

/** The promises that run: the set removes each one when it settles, so a long-lived `serve` keeps only the requests that it has not answered. */
export const runningSet = () => {
  const running = new Set<Promise<unknown>>();

  return {
    add: (work: Promise<unknown>) => {
      const tracked = work.finally(() => {
        running.delete(tracked);
      });

      running.add(tracked);
    },
    size: () => running.size,
    settled: async () => {
      await Promise.all(running);
    },
  };
};

/** Runs the request loop of `serve` and passes each valid request to `dispatch`. */
export const serve = async (dispatch = main) => {
  const answers = runningSet();
  const cut = new AbortController();
  endWhen(cut.signal);

  for await (const line of createInterface({ input: process.stdin })) {
    answers.add(respond(line, dispatch));
  }

  const grace = setTimeout(() => {
    cut.abort();
    process.exit(CUT_STATUS);
  }, GRACE_MS);

  await answers.settled();
  clearTimeout(grace);

  return null;
};

/**
 * `serve`: reads one request `{ id, argv, input? }` for each line of standard input, runs them at the same time, and writes one line
 * `{ id, code, stdout, stderr }` for each. At the end of standard input it ends when it answered each request it holds, and at the
 * latest after {@link GRACE_MS}: it then ends with SIGTERM each process that a request waits for, and exits with status 124, as
 * `timeout(1)` does, with no answer for those requests. Detached processes, for example the trash sweep or `warm`, continue.
 */
export const run = async (args: string[]) => {
  parseArgs({ args, options: {} });

  return await serve();
};
