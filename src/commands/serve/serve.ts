import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { main } from "@/cli/cli.ts";
import { isJsonObject, isString, isStringList } from "@/core/proc/proc.ts";

interface Request {
  id?: unknown;
  argv?: unknown;
  input?: unknown;
}

const BAD_REQUEST = `${JSON.stringify({ error: { code: "bad_args", message: "serve: bad request" } })}\n`;

const parse = (line: string) => {
  try {
    const value: unknown = JSON.parse(line);

    // SAFETY: each field of `Request` is optional and `unknown`, so each JSON object is one.
    return isJsonObject(value) ? (value as Request) : {};
  } catch {
    return {};
  }
};

const answer = async (line: string) => {
  const { argv, id, input } = parse(line);
  // SAFETY: a safe integer is a number.
  const known = Number.isSafeInteger(id) ? (id as number) : null;

  if (known === null || !isStringList(argv) || argv[0] === "serve") {
    return { code: 1, id: known, stderr: "", stdout: BAD_REQUEST };
  }

  const result = await main(argv, () => (isString(input) ? input : ""));

  return { id: known, ...result };
};

const respond = async (line: string) => {
  const reply = await answer(line);
  process.stdout.write(
    `${JSON.stringify(reply, ["id", "code", "stdout", "stderr"])}\n`
  );
};

/**
 * `serve`: reads one request `{ id, argv, input? }` for each line of standard input, runs them at the same time, and writes one line
 * `{ id, code, stdout, stderr }` for each. It ends at the end of standard input.
 */
export const run = async (args: string[]) => {
  parseArgs({ args, options: {} });
  const answers = new Set<Promise<void>>();

  for await (const line of createInterface({ input: process.stdin })) {
    answers.add(respond(line));
  }

  await Promise.all(answers);

  return null;
};
