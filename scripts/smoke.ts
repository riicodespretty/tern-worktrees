import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { CreateResult } from "@/commands/create/plan.ts";
import { run } from "@/core/proc/proc.ts";
import { blocksUnder, ls, ternBin } from "@/tern/tern.ts";

const CLI = path.resolve(import.meta.dirname, "..", "bin", "tern-wt");
const tempRoot = mkdtempSync(path.join(realpathSync(tmpdir()), "twt-smoke-"));

const env = {
  GIT_ALLOW_PROTOCOL: "file",
  GIT_AUTHOR_EMAIL: "smoke@example.com",
  GIT_AUTHOR_NAME: "Smoke",
  GIT_COMMITTER_EMAIL: "smoke@example.com",
  GIT_COMMITTER_NAME: "Smoke",
  GIT_TERMINAL_PROMPT: "0",
  TERN_CONFIG_DIR: path.join(tempRoot, "tern-config"),
  TERN_DAEMON_SOCKET: path.join(tempRoot, "tern.sock"),
  TERN_PLUGIN_DATA: path.join(tempRoot, "plugin-data"),
  TERN_WT_HOME: path.join(tempRoot, "home"),
  TERN_WT_OMP: path.join(tempRoot, "no-omp"),
  TERN_WT_OVNFS: path.join(tempRoot, "no-ovnfs"),
};

Object.assign(process.env, env);

const check = (ok: boolean, message: string) => {
  if (!ok) {
    throw new Error(message);
  }
};

const must = async (argv: string[]) => {
  const result = await run(argv);
  check(
    result.status === 0,
    `${argv.join(" ")} exited ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`
  );

  return result.stdout;
};

const cli = async (...args: string[]) => {
  const stdout = await must([CLI, ...args]);

  // SAFETY: the CLI prints one JSON object for each command.
  return JSON.parse(stdout) as CreateResult;
};

const waitFor = async (
  ready: () => boolean | Promise<boolean>,
  what: string
) => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Each poll waits for the one before it.
    if (await ready()) {
      return;
    }

    // oxlint-disable-next-line no-await-in-loop -- A poll of the live Tern daemon.
    await sleep(100);
  }

  throw new Error(`${what} after 30 s`);
};

const makeClone = async () => {
  const origin = path.join(tempRoot, "origin.git");
  const clone = path.join(tempRoot, "twt-smoke");
  await must(["git", "init", "-q", "--bare", "--initial-branch=main", origin]);
  await must(["git", "clone", "-q", origin, clone]);
  writeFileSync(path.join(clone, "README.md"), "smoke\n");
  await must(["git", "-C", clone, "add", "README.md"]);
  await must(["git", "-C", clone, "commit", "-q", "-m", "initial"]);
  await must([
    "git",
    "-C",
    clone,
    "push",
    "-q",
    "-u",
    "origin",
    "main",
    "main:feature/x",
  ]);
  await must(["git", "-C", clone, "remote", "set-head", "origin", "main"]);
  await must([
    "git",
    "-C",
    clone,
    "remote",
    "set-url",
    "origin",
    "https://github.com/smoke/twt-smoke.git",
  ]);

  return clone;
};

const smoke = async () => {
  const clone = await makeClone();
  writeFileSync(
    path.join(env.TERN_PLUGIN_DATA, "config.json"),
    JSON.stringify({ setup: { "smoke/twt-smoke": ["touch .setup-ran"] } })
  );

  const created = await cli("create", "--repo", clone, "--branch", "feature/x");
  check(created.tab?.opened === true, "create: the tab did not open");
  check(
    created.setup?.typed === true,
    `create: setup not typed: ${created.warnings.join("; ")}`
  );
  await waitFor(
    async () => blocksUnder(await ls(), created.path).length > 0,
    `no block under ${created.path}`
  );
  await waitFor(
    () => existsSync(path.join(created.path, ".setup-ran")),
    "the setup line did not run"
  );
  rmSync(path.join(created.path, ".setup-ran"));

  const reused = await cli("create", "--repo", clone, "--branch", "feature/x");
  check(reused.tab?.opened === false, "create again: a new tab opened");

  await cli("remove", created.path);
  const left = blocksUnder(await ls(), created.path);
  check(
    left.length === 0,
    `remove: ${left.length} blocks left under ${created.path}`
  );
};

mkdirSync(env.TERN_PLUGIN_DATA, { recursive: true });

mkdirSync(env.TERN_CONFIG_DIR, { recursive: true });

const daemon = spawn(
  ternBin(),
  ["daemon", "--socket", env.TERN_DAEMON_SOCKET],
  {
    stdio: "ignore",
  }
);

try {
  await Promise.race([
    once(daemon, "error").then(([error]) => {
      throw error;
    }),
    waitFor(() => existsSync(env.TERN_DAEMON_SOCKET), "no Tern daemon socket"),
  ]);
  await smoke();
  process.stdout.write("smoke ok\n");
} catch (error) {
  process.stderr.write(
    `smoke failed: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
} finally {
  if (daemon.exitCode === null && daemon.signalCode === null) {
    const exited = once(daemon, "exit");
    daemon.kill();
    await exited;
  }

  rmSync(tempRoot, { force: true, recursive: true });
}
