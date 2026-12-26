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
 * How long `serve` waits for its unanswered requests after its standard input ends: 5 s more than the 120 s after which the
 * plugin drops a call (`TIMEOUT_MS` of `lib/cli.luau`). The plugin sent those requests before the input ended, so every call
 * that is still unanswered at the end of this time has already timed out. This matters because the plugin reruns a call as one
 * process if the child exits while the call is still waiting. Without the extra time, that rerun could start just before the
 * timer of the call fails it. Local work past its point of no return, for example a `remove` past its trash move, has this time
 * to complete.
 */
export const GRACE_MS = 125_000;

const CUT_STATUS = 124;

const parse = (line: string) => {
  try {
    const value: unknown = JSON.parse(line);

    // SAFETY: every field of `Request` is optional and `unknown`, so any JSON object is a valid `Request`.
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
 * `serve`: reads one request `{ id, argv, input? }` from each line of standard input, runs the requests at the same time, and
 * writes one line `{ id, code, stdout, stderr }` for each. After standard input ends, it exits as soon as all requests are
 * answered. If some are still unanswered after {@link GRACE_MS}, it stops the processes that they wait for with SIGTERM and
 * exits with status 124, as `timeout(1)` does. Those requests get no answer. Detached processes, for example the trash sweep or
 * `warm`, continue.
 */
export const run = async (args: string[]) => {
  parseArgs({ args, options: {} });

  return await serve();
};
