import { ChildProcess, spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";

import { afterAll, afterEach } from "vite-plus/test";

import { useSleeper } from "@/commands/warm/warm.ts";
import { inOrder } from "@/core/in-order.ts";
import { useSpawner } from "@/core/proc/proc.ts";

import { FAKES, gitRunner, ovnfsNew, removeDetached } from "./global-setup.ts";
import type { FakeName } from "./global-setup.ts";

process.env.GIT_CEILING_DIRECTORIES = path.dirname(process.cwd());

process.env.TERN_BIN = "/usr/bin/false";

process.env.TERN_EXE = "/usr/bin/false";

/** What a fake tool answers: its exit status (default 0), standard output and standard error. */
export interface Answer {
  status?: number;
  stdout?: string;
  stderr?: string;
}

/** Answers one call of a fake tool from its arguments, its folder and the text on its standard input. */
export type Handler = (
  args: string[],
  cwd: string,
  stdin: string
) => Answer | Promise<Answer>;

/** The state of the spawn wrapper, which `useRepo` also sets. */
export interface HarnessState {
  /** True while `useRepo` holds a copy: a fake tool with no handler then exits 127. */
  active: boolean;
  /** The folders of the copies of the test file, which it removes when it ends. */
  copies: string[];
  /** The handler, the arguments and the folder of each call of each faked tool. */
  fakes: Map<string, { handler: Handler; calls: string[][]; cwds: string[] }>;
  /** The command and arguments of each detached process that started while `useRepo` holds a copy. They run only in {@link settle}. */
  background: string[][];
  /** One-shot actions that run right before matching real git calls. */
  gitBefores: {
    match: (args: string[]) => boolean;
    action: () => Promise<void> | void;
  }[];
  /** The git calls that fail on purpose, and their exit status. */
  gitFails: {
    match: (args: string[]) => boolean;
    stderr: string;
    status: number;
  }[];
  /** The base name and arguments of each process that started in the test. */
  spawned: string[][];
  /** Runs when a test fakes a tool, so `useRepo` can point `TERN_WT_OMP` or `TERN_WT_OVNFS` at the stub. */
  onFake: ((name: string) => void) | null;
  /** The time of each wait of `warm` in the test, which ends at once: no test waits for the clock. */
  sleeps: number[];
  /** Runs at each wait, as a replacement for the time that can pass, for example to make files older. */
  onSleep: (() => void) | null;
}

/** The state of the spawn wrapper, which `useRepo` also sets. */
export const harnessState: HarnessState = {
  active: false,
  background: [],
  copies: [],
  fakes: new Map(),
  gitBefores: [],
  gitFails: [],
  onFake: null,
  onSleep: null,
  sleeps: [],
  spawned: [],
};

const FAKE_NAMES: ReadonlySet<string> = new Set(FAKES);

const handlerOf = (program: string, args: string[], cwd: string) => {
  const fake = harnessState.fakes.get(program);

  if (fake) {
    fake.calls.push(args);
    fake.cwds.push(cwd);

    return fake.handler;
  }

  const fail =
    program === "git"
      ? harnessState.gitFails.find(({ match }) => match(args))
      : undefined;

  if (fail) {
    return () => ({ status: fail.status, stderr: fail.stderr });
  }

  if (harnessState.active && FAKE_NAMES.has(program)) {
    return () => ({ status: 127, stderr: `${program}: no fake in the test` });
  }

  return null;
};

const fakeChild = (
  child: ChildProcess,
  run: (stdin: string) => Answer | Promise<Answer>
) => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const input: Buffer[] = [];

  const answer = async () => {
    const result = await run(Buffer.concat(input).toString());
    const status = result.status ?? 0;
    stdout.end(result.stdout ?? "");
    stderr.end(result.stderr ?? "");
    setImmediate(() => {
      Object.assign(child, { exitCode: status });
      child.emit("exit", status, null);
      child.emit("close", status, null);
    });
  };

  const stdin = new Writable({
    final: (done) => {
      done();
      void answer();
    },
    write: (chunk: Buffer, _encoding, done) => {
      input.push(chunk);
      done();
    },
  });

  return Object.assign(child, { stderr, stdin, stdout });
};

const ignoreClosedPipe = (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") {
    throw error;
  }
};

const runReal = async (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  stdin: string
) => {
  const real = spawn(command, args, options);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  real.stdout?.on("data", (chunk: Buffer) => {
    out.push(chunk);
  });
  real.stderr?.on("data", (chunk: Buffer) => {
    err.push(chunk);
  });
  real.stdin?.on("error", ignoreClosedPipe);
  real.stdin?.end(stdin);
  await once(real, "close");

  return {
    status: real.exitCode ?? 1,
    stderr: Buffer.concat(err).toString(),
    stdout: Buffer.concat(out).toString(),
  };
};

const takeBefore = (program: string, args: string[]) => {
  if (program !== "git") {
    return null;
  }

  const index = harnessState.gitBefores.findIndex(({ match }) => match(args));

  if (index === -1) {
    return null;
  }

  return harnessState.gitBefores.splice(index, 1)[0].action;
};

const resolveHandler = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  program: string,
  cwd: string,
  held: boolean
) => {
  if (held) {
    return (() => ({})) satisfies Handler;
  }

  const before = takeBefore(program, [...args]);

  if (!before) {
    return handlerOf(program, [...args], cwd);
  }

  return (async (callArgs, callCwd, stdin) => {
    await before();
    const intercepted = handlerOf(program, callArgs, callCwd);

    return intercepted
      ? await intercepted(callArgs, callCwd, stdin)
      : await runReal(command, args, options, stdin);
  }) satisfies Handler;
};

// SAFETY: `harnessSpawn` returns a `ChildProcess` matching the Node `spawn` overloads that `proc.ts` calls.
const harnessSpawn = ((
  command: string,
  args: readonly string[] = [],
  options: SpawnOptions = {}
) => {
  const program = path.basename(command);
  const cwd = String(options.cwd ?? process.cwd());
  const held = harnessState.active && options.detached === true;
  harnessState.spawned.push([program, ...args]);

  if (held) {
    harnessState.background.push([command, ...args]);
  }

  const handler: Handler | null = resolveHandler(
    command,
    args,
    options,
    program,
    cwd,
    held
  );

  if (!handler) {
    return spawn(command, args, options);
  }

  const child = fakeChild(
    new ChildProcess(),
    async (stdin) => await handler([...args], cwd, stdin)
  );

  if (options.stdio === "ignore" || options.stdio?.[0] === "ignore") {
    child.stdin.end();
  }

  return child;
}) as typeof spawn;

useSpawner(harnessSpawn);

useSleeper(async (ms: number) => {
  harnessState.sleeps.push(ms);
  harnessState.onSleep?.();
  await Promise.resolve();
});

afterAll(() => {
  if (harnessState.copies.length > 0) {
    removeDetached(harnessState.copies.splice(0));
  }
});

afterEach(() => {
  harnessState.sleeps.length = 0;
  harnessState.onSleep = null;
  harnessState.fakes.clear();
  harnessState.gitBefores.length = 0;
  harnessState.gitFails.length = 0;
  harnessState.spawned.length = 0;
  harnessState.background.length = 0;
});

/**
 * The command and arguments of each detached process that started while `useRepo` holds a copy. They run only in {@link settle}.
 *
 * @returns The live list of the test.
 */
export const background = () => harnessState.background;

/** Runs a function on each item in order, for the setup of a test whose git calls cannot overlap. */
export { inOrder } from "@/core/in-order.ts";

/** Runs or detaches one process through the harness spawner. */
export { detach, run as runProcess } from "@/core/proc/proc.ts";

/** Runs each detached process of the test for real with the env of the test, one at a time, and waits for each to exit. */
export const settle = async () => {
  await inOrder(
    harnessState.background.splice(0),
    async ([command, ...args]) => {
      await once(spawn(command, args, { stdio: "ignore" }), "close");
    }
  );
};

/**
 * Fakes the tool `name` until the end of the test: each process with that base name answers with `handler`, and the call goes to `calls`.
 *
 * @param name - The tool to fake.
 * @param handler - Answers each call.
 * @returns The arguments of each call, in order, and `handler`, so a second fake can wrap it.
 */
export const fakeTool = (name: FakeName, handler: Handler) => {
  const calls: string[][] = [];
  const cwds: string[] = [];
  const fake = { calls, cwds, handler };
  harnessState.fakes.set(name, fake);
  harnessState.onFake?.(name);

  return { calls: fake.calls, cwds: fake.cwds, handler };
};

/**
 * Makes each git call that `match` accepts exit with `status` and `stderr` until the end of the test. Each other git call runs for real.
 *
 * @param match - Tells if a git call fails, from its arguments.
 * @param stderr - The standard error of the failed call.
 * @param status - The exit status of the failed call.
 */
export const failGit = (
  match: (args: string[]) => boolean,
  stderr: string,
  status = 1
) => {
  harnessState.gitFails.push({ match, status, stderr });
};

/**
 * The base name and arguments of each process that started in the test, faked or real, in order.
 *
 * @returns The live list of the test.
 */
export const spawned = () => harnessState.spawned;

/**
 * The time of each wait of `node:timers/promises` in the test, in order.
 *
 * @returns The live list of the test.
 */
export const sleeps = () => harnessState.sleeps;

/**
 * Runs `effect` at each wait until the end of the test, as a replacement for the time that can pass, for example to make files older.
 *
 * @param effect - Runs at each wait.
 */
export const onSleep = (effect: () => void) => {
  harnessState.onSleep = effect;
};

/** Runs `action` one time right before the first git call that `match` accepts. */
export const beforeGit = (
  match: (args: string[]) => boolean,
  action: () => Promise<void> | void
) => {
  harnessState.gitBefores.push({ action, match });
};

/** Ends the failures of {@link failGit} before the end of the test, so that each subsequent git call runs for real. */
export const clearGitFails = () => {
  harnessState.gitFails.length = 0;
};

const git = gitRunner("git", () => process.env);

const LISTED = {
  base: "b_fake",
  created: "2026-01-01T00:00:00Z",
  dirty: false,
  git: true,
  touched: "2026-01-01T00:00:00Z",
};

const readRecords = async (dir: string) => {
  const records = path.join(dir, "checkouts");
  const names = existsSync(records) ? await readdir(records) : [];

  return await Promise.all(
    names.map(async (name) => {
      const source = await readFile(path.join(records, name), "utf-8");

      const checkout = path.join(dir, "mount", name);

      return { ...LISTED, name, path: checkout, source: source.trim() };
    })
  );
};

/**
 * Fakes ovnfs 0.12 with its state in the folder `ovnfs` adjacent to `repo.home`, which holds the checkout of the template `checkout`. It answers
 * the arguments that `src/ovnfs/ovnfs.ts` sends: `new <dir> --name <n> --rev <commit>`, `ls --json`, `status --json` and `rm --force <n>`.
 *
 * @param repo - The repo of the test. Its `home` is adjacent to the folder `ovnfs`.
 * @param failing - A verb that exits 1, as `ovnfs_failed` tests need.
 * @returns The arguments of each call, in order.
 */
export const fakeOvnfs = (repo: { home: string }, failing?: string) =>
  fakeTool("ovnfs", async (args) => {
    if (args[0] === failing) {
      return { status: 1, stderr: `fake ovnfs: ${failing} failed` };
    }

    const dir = path.join(path.dirname(repo.home), "ovnfs");
    const mount = path.join(dir, "mount");
    const checkouts = await readRecords(dir);
    const [verb, src, , name, , rev] = args;
    const record = checkouts.find((entry) => entry.name === (name ?? args[2]));

    if (verb === "status") {
      return {
        stdout: `${JSON.stringify({ build_version: "v0.12.0", version: 5, mount })}\n`,
      };
    }

    if (verb === "new") {
      return record
        ? { status: 1, stderr: `exists: checkout ${name} already exists` }
        : { stdout: `${await ovnfsNew(git, dir, src, name, rev)}\n` };
    }

    if (verb === "rm") {
      if (!record) {
        return { status: 1, stderr: `fake ovnfs: no checkout ${args[2]}` };
      }

      await git(record.source, "remote", "remove", `ovnfs/${record.name}`);
      await Promise.all(
        ["mount", "git", "checkouts"].map(async (sub) => {
          await rm(path.join(dir, sub, record.name), {
            force: true,
            recursive: true,
          });
        })
      );

      return {};
    }

    return { stdout: `${JSON.stringify({ checkouts, snapshots: [] })}\n` };
  });
