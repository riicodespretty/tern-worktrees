import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { CreateResult } from "@/commands/create/types.ts";
import type { ListResult } from "@/commands/list/list.ts";
import { userHome } from "@/config/paths/paths.ts";
import { run } from "@/core/proc/proc.ts";
import type { RunOptions } from "@/core/proc/proc.ts";
import { git } from "@/git/git.ts";
import { blocksUnder, ls, ternBin } from "@/tern/tern.ts";

import { within } from "./exit-wait.ts";
import { buildRepo } from "./repo.fixture.ts";

const CLI = path.resolve(import.meta.dirname, "..", "bin", "tern-wt");
const smokeName = `twt-smoke-${Math.floor(Date.now() / 1000)}`;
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

const cliWith = async <T>(opts: RunOptions, ...args: string[]) => {
  const result = await run([CLI, ...args], opts);
  check(
    result.status === 0,
    `tern-wt ${args.join(" ")} exited ${result.status}: ${result.stdout.trim()}`
  );

  // SAFETY: the CLI prints one JSON object for each command.
  return JSON.parse(result.stdout) as T;
};

const cli = async <T>(...args: string[]) => await cliWith<T>({}, ...args);

const gitIn = async (dir: string, ...args: string[]) =>
  await git.must(["-C", dir, ...args]);

const makeClone = async () => {
  const repo = await buildRepo(gitIn, tempRoot, smokeName, "smoke\n");
  await repo.pushBranch("feature/x");

  return repo;
};

const POLL_MS = 100;

const waitFor = async (
  ready: () => boolean | Promise<boolean>,
  what: string,
  attempts = 50,
  seconds = (attempts * POLL_MS) / 1000
) => {
  if (await ready()) {
    return;
  }

  check(attempts > 1, `${what} after ${seconds}s`);
  await sleep(POLL_MS);
  await waitFor(ready, what, attempts - 1, seconds);
};

const waitForBlock = async (dir: string) => {
  await waitFor(
    async () => blocksUnder(await ls(), dir).length > 0,
    `no block under ${dir}`
  );
};

const smoke = async () => {
  const repo = await makeClone();
  const clone = repo.dir;
  await git.must([
    "-C",
    clone,
    "remote",
    "set-url",
    "origin",
    "https://github.com/smoke/twt-smoke.git",
  ]);
  writeFileSync(
    path.join(env.TERN_PLUGIN_DATA, "config.json"),
    JSON.stringify({ setup: { "smoke/twt-smoke": ["touch .setup-ran"] } })
  );

  const created = await cli<CreateResult>(
    "create",
    "--repo",
    clone,
    "--branch",
    "feature/x"
  );

  check(
    created.status === "created",
    `create: status ${created.status}, not created`
  );
  check(created.tab?.opened === true, "create: the tab did not open");
  check(
    created.setup?.typed === true,
    `create: setup ${JSON.stringify(created.setup)}, not typed; warnings ${created.warnings.join("; ")}`
  );
  await waitForBlock(created.path);
  const marker = path.join(created.path, ".setup-ran");
  await waitFor(() => existsSync(marker), `no ${marker}`, 300);
  process.stdout.write(`setup commands ran: ${marker}\n`);
  rmSync(marker);

  const reused = await cli<CreateResult>(
    "create",
    "--repo",
    clone,
    "--branch",
    "feature/x"
  );

  check(
    reused.status === "reused",
    `create again: status ${reused.status}, not reused`
  );
  check(reused.tab?.opened === false, "create again: a new tab opened");
  check(
    reused.setup === null,
    `create again: setup ${JSON.stringify(reused.setup)}, not null`
  );
  const listed = await cli<ListResult>("list");
  check(
    listed.worktrees.length === 1,
    `list: ${listed.worktrees.length} worktrees, not 1`
  );
  await git.must(["-C", clone, "remote", "set-url", "origin", repo.origin]);
  await cli("remove", created.path);
  check(!existsSync(created.path), `remove: ${created.path} still exists`);
  const blocksLeft = blocksUnder(await ls(), created.path);
  check(
    blocksLeft.length === 0,
    `remove: ${blocksLeft.length} blocks left under ${created.path}`
  );
};

interface OvnfsScratch {
  bin: string;
  env: Record<string, string>;
  ghDir: string;
  mount: string;
  root: string;
  state: string;
}

let mountLeft = false;

const checkoutSmoke = async ({
  bin,
  env: ovnfsEnv,
  ghDir,
  mount,
  root,
}: OvnfsScratch) => {
  const opts = { env: ovnfsEnv };
  const subBase = path.join(root, "sub");
  const mainBase = path.join(root, "main");
  mkdirSync(subBase, { recursive: true });
  mkdirSync(mainBase, { recursive: true });
  const sub = await buildRepo(gitIn, subBase, "sub", "sub\n");
  const repo = await buildRepo(gitIn, mainBase, smokeName, "smoke\n");
  await git.must([
    "-C",
    repo.dir,
    "submodule",
    "--quiet",
    "add",
    sub.origin,
    "sub",
  ]);
  await git.must(["-C", repo.dir, "commit", "--quiet", "-m", "add sub"]);
  await git.must(["-C", repo.dir, "push", "--quiet", "origin", "main"]);
  await git.must([
    "-C",
    repo.dir,
    "remote",
    "set-url",
    "origin",
    "https://github.com/smoke/twt-smoke-ovnfs.git",
  ]);
  writeFileSync(
    path.join(
      ghDir,
      "issue_view_5_--repo_smoke_twt-smoke-ovnfs_--json_number,title,labels,issueType,state.json"
    ),
    JSON.stringify({
      issueType: null,
      labels: [],
      number: 5,
      state: "OPEN",
      title: "Smoke check",
    })
  );

  const created = await cliWith<CreateResult>(
    opts,
    "create",
    "--repo",
    repo.dir,
    "--issue",
    "#5",
    "--no-tab"
  );

  check(
    created.kind === "checkout" && created.path.startsWith(`${mount}/`),
    `create --issue: kind ${created.kind} at ${created.path}, not a checkout in ${mount}`
  );
  const key = `branch.${created.branch}.ternIssue`;

  const issueInCheckout = await git.must([
    "-C",
    created.path,
    "config",
    "--get",
    key,
  ]);

  check(
    issueInCheckout.trim() !== "",
    `create --issue: no ${key} in the checkout`
  );

  const issueInMain = await run([
    "git",
    "-C",
    repo.dir,
    "config",
    "--get",
    key,
  ]);

  check(
    issueInMain.status === 1,
    `create --issue: ${key} is in the main checkout`
  );
  const subDir = path.join(created.path, "sub");
  const subTop = await git.must(["-C", subDir, "rev-parse", "--show-toplevel"]);
  check(
    subTop.trim() === subDir,
    `create --issue: the submodule ${subDir} is not initialized`
  );
  const listed = await cliWith<ListResult>(opts, "list", "--all");
  check(
    listed.checkoutRoot !== null &&
      created.path.startsWith(`${listed.checkoutRoot}/`),
    `list: checkoutRoot ${listed.checkoutRoot} does not hold ${created.path}`
  );
  check(
    listed.worktrees.some(
      (row) => row.path === created.path && row.kind === "checkout"
    ),
    `list: no checkout row for ${created.path}`
  );
  await git.must([
    "-C",
    created.path,
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "only in the checkout",
  ]);
  await git.must(["-C", repo.dir, "remote", "set-url", "origin", repo.origin]);
  const refused = await run([CLI, "remove", created.path], opts);
  check(
    refused.status === 1 && refused.stdout.includes('"dirty_worktree"'),
    `remove: ${refused.stdout.trim()}, not dirty_worktree`
  );
  await cliWith(opts, "remove", "--force", created.path);
  check(
    !existsSync(created.path),
    `remove --force: ${created.path} still exists`
  );
  const listing = await run([bin, "ls", "--json"], opts);
  check(
    listing.status === 0 && !listing.stdout.includes(created.path),
    `remove --force: ovnfs ls still lists ${created.path}`
  );
  const remotes = await git.must(["-C", repo.dir, "remote"]);
  check(
    !remotes.includes("ovnfs/"),
    `remove --force: the main checkout keeps the remotes ${remotes.trim()}`
  );
};

const ovnfsSmoke = async () => {
  if (process.env.TERN_WT_SMOKE_OVNFS !== "1") {
    return;
  }

  const ovnfsPath = `${process.env.PATH ?? ""}:${path.join(userHome(), "Library", "Application Support", "Tern", "ovnfs", "bin")}`;

  const found = await run(["sh", "-c", "command -v ovnfs"], {
    env: { PATH: ovnfsPath },
  });

  const bin = found.stdout.trim();

  if (bin === "") {
    process.stdout.write("ovnfs not found: the real-ovnfs step did not run\n");

    return;
  }

  const root = path.join(tempRoot, "ovnfs");
  const ghBin = path.join(root, "gh-bin");

  const scratch = {
    bin,
    root,
    ghDir: path.join(root, "gh"),
    mount: path.join(root, "checkouts"),
    state: path.join(root, "state"),
  };

  const ovnfs: OvnfsScratch = {
    ...scratch,
    env: {
      FAKE_GH_DIR: scratch.ghDir,
      OVNFS_MOUNT: scratch.mount,
      OVNFS_STATE: scratch.state,
      PATH: `${ghBin}:${process.env.PATH ?? ""}`,
      TERN_WT_OVNFS: bin,
    },
  };

  mkdirSync(ghBin, { recursive: true });
  mkdirSync(scratch.ghDir, { recursive: true });
  symlinkSync(
    path.resolve(import.meta.dirname, "..", "test", "fixtures", "bin", "gh"),
    path.join(ghBin, "gh")
  );

  const mounted = async () => {
    const table = await run(["mount"]);

    return table.stdout.split("\n").filter((line) => line.includes(root));
  };

  const serve = spawn(bin, ["serve"], {
    env: { ...process.env, ...ovnfs.env },
    stdio: "ignore",
  });

  serve.unref();

  try {
    await waitFor(async () => {
      const lines = await mounted();

      return lines.length > 0;
    }, `no ovnfs mount at ${scratch.mount}`);
    await checkoutSmoke(ovnfs);
    process.stdout.write("real-ovnfs step ok\n");
  } finally {
    if (serve.exitCode === null && serve.signalCode === null) {
      const exited = once(serve, "exit");
      await run([bin, "stop"], { env: ovnfs.env });
      await within(exited, 10_000);
    }

    const left = await mounted();
    mountLeft = left.length > 0;
    check(
      !mountLeft,
      `mounts left under ${root}: ${left.join("; ")}. Clean up with: OVNFS_STATE='${scratch.state}' OVNFS_MOUNT='${scratch.mount}' '${bin}' stop && rm -rf '${tempRoot}'`
    );
  }
};

mkdirSync(env.TERN_PLUGIN_DATA, { recursive: true });

mkdirSync(env.TERN_CONFIG_DIR, { recursive: true });

const daemon = spawn(
  ternBin(),
  ["daemon", "--socket", env.TERN_DAEMON_SOCKET],
  { stdio: "ignore" }
);

let spawnError: Error | undefined;

daemon.on("error", (error) => {
  spawnError = error;
});

try {
  await waitFor(() => {
    if (spawnError) {
      throw spawnError;
    }

    return existsSync(env.TERN_DAEMON_SOCKET);
  }, `no Tern daemon socket at ${env.TERN_DAEMON_SOCKET}`);
  await smoke();
  await ovnfsSmoke();
  process.stdout.write("smoke ok\n");
} catch (error) {
  process.stderr.write(
    `smoke failed: ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
} finally {
  if (daemon.exitCode === null && daemon.signalCode === null && !spawnError) {
    const exited = once(daemon, "exit");
    daemon.kill();
    await exited;
  }

  if (!mountLeft) {
    rmSync(tempRoot, { force: true, recursive: true });
  }
}
