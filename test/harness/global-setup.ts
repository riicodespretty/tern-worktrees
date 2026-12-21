import { execFile, spawn } from "node:child_process";
import type { ExecFileOptionsWithStringEncoding } from "node:child_process";
import { once } from "node:events";
import { constants, lstatSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { TestProject } from "vite-plus/test/node";

declare module "vitest" {
  interface ProvidedContext {
    templates: string;
  }
}

/** The repositories that the run builds one time. Each holds `home/` (the `HOME` of a test) and the main checkout `repo/`. */
export type TemplateName =
  | "plain"
  | "origin"
  | "submodule"
  | "checkout"
  | "relocation";

/** The external tools that a test can fake. A test does not run the real one. */
export const FAKES = ["gh", "omp", "ovnfs", "tern", "ps", "pgrep"] as const;

/** The name of an external tool that a test can fake. */
export type FakeName = (typeof FAKES)[number];

/** Runs git in `cwd` and returns its standard output. */
export type Git = (cwd: string, ...args: string[]) => Promise<string>;

/** The env vars that can point git or omp away from the folders of a test, for example `GIT_DIR` in a git hook. Builds and tests run without them. */
export const LEAKY_ENV = /^(?:GIT_|OMP_|PI_|XDG_DATA_HOME$|XDG_CONFIG_HOME$)/u;

/**
 * Runs `file` with `execFile`, which the spawn mock of a white-box test does not change, and returns its exit status and two outputs. It
 * rejects only when the process does not start or ends on a signal.
 */
export const exec = async (
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding = {}
) => {
  const child = execFile(file, args, options);
  const output = { stderr: "", stdout: "" };
  child.stdout?.on("data", (chunk: string) => {
    output.stdout += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    output.stderr += chunk;
  });
  await once(child, "close");

  if (child.exitCode === null) {
    throw new Error(`${file} ended on ${child.signalCode}`);
  }

  return { ...output, status: child.exitCode };
};

/** Runs {@link exec} and returns the standard output. A status other than 0 rejects with the standard error in the message. */
export const mustExec = async (
  file: string,
  args: readonly string[],
  options?: ExecFileOptionsWithStringEncoding
) => {
  const { status, stderr, stdout } = await exec(file, args, options);

  if (status !== 0) {
    throw new Error(`${file} ${args.join(" ")} exited ${status}: ${stderr}`);
  }

  return stdout;
};

/**
 * Makes a {@link Git} that runs `bin` with the env that `env` returns at each call. A failed git rejects with its standard error in the message.
 *
 * @param bin - The git binary.
 * @param env - Returns the env of each git call.
 * @returns The git runner.
 */
export const gitRunner =
  (bin: string, env: () => NodeJS.ProcessEnv) =>
  async (cwd: string, ...args: string[]) =>
    await mustExec(bin, ["-C", cwd, ...args], { env: env() });

const GIT_CONFIG =
  '[user]\nname = Test\nemail = test@example.com\n[init]\ndefaultBranch = main\n[maintenance]\nauto = false\n[gc]\nauto = 0\n[protocol "file"]\nallow = always\n[protocol "https"]\nallow = never\n[protocol "http"]\nallow = never\n[protocol "git"]\nallow = never\n';

const COPY = {
  mode: constants.COPYFILE_FICLONE,
  recursive: true,
  verbatimSymlinks: true,
} as const;

const PLAIN_FILES = {
  ".gitignore": "*.log\n",
  "README.md": "test\n",
  "src/index.ts": "export {};\n",
};

const COMMON_DIR = ["rev-parse", "--path-format=absolute", "--git-common-dir"];

const IGNORED_FILES =
  "ls-files --others --ignored --exclude-standard --directory -z".split(" ");

const commitFiles = async (
  git: Git,
  dir: string,
  files: Record<string, string>
) => {
  await Promise.all(
    Object.entries(files).map(async ([file, text]) => {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), text);
    })
  );
  await git(dir, "add", "--all");
  await git(dir, "commit", "--quiet", "-m", "initial");
};

/**
 * Makes the ovnfs checkout `name` of `src` at `rev` in the state folder `state`, as ovnfs 0.12 does: a copy of the git folder without its
 * linked worktrees, a detached HEAD, the ignored files of `src`, and the remote `ovnfs/<name>` in `src`. The fake ovnfs and the template
 * `checkout` use it.
 *
 * @param git - Runs real git.
 * @param state - The folder that holds `git/`, `mount/` and the records in `checkouts/`.
 * @param src - The main checkout.
 * @param name - The name of the checkout.
 * @param rev - The commit of the detached HEAD.
 * @returns The path of the checkout.
 */
export const ovnfsNew = async (
  git: Git,
  state: string,
  src: string,
  name: string,
  rev: string
) => {
  const common = await git(src, ...COMMON_DIR);
  const gitdir = path.join(state, "git", name);
  const dest = path.join(state, "mount", name);
  await mkdir(path.join(state, "checkouts"), { recursive: true });
  await cp(common.trim(), gitdir, COPY);
  await rm(path.join(gitdir, "worktrees"), { force: true, recursive: true });
  await mkdir(dest, { recursive: true });
  await writeFile(path.join(dest, ".git"), `gitdir: ${gitdir}\n`);
  await git(dest, "checkout", "--quiet", "--force", "--detach", rev);

  const ignored = await git(src, ...IGNORED_FILES);
  await Promise.all(
    ignored
      .split("\0")
      .filter((file) => file !== "")
      .map(async (file) => {
        await cp(path.join(src, file), path.join(dest, file), COPY);
      })
  );
  await git(src, "remote", "add", `ovnfs/${name}`, dest);
  await writeFile(path.join(state, "checkouts", name), `${src}\n`);

  return dest;
};

const buildOrigin = async (git: Git, tree: string) => {
  const origin = path.join(tree, "origin.git");
  const repo = path.join(tree, "repo");
  await git(tree, "init", "--quiet", "--bare", origin);
  await git(tree, "clone", "--quiet", origin, repo);
  await commitFiles(git, repo, PLAIN_FILES);
  await git(repo, "push", "--quiet", "-u", "origin", "main");
  await git(repo, "remote", "set-head", "origin", "main");

  return repo;
};

const BUILDS: Record<TemplateName, (git: Git, tree: string) => Promise<void>> =
  {
    checkout: async (git, tree) => {
      const repo = path.join(tree, "repo");
      await git(tree, "init", "--quiet", repo);
      await commitFiles(git, repo, PLAIN_FILES);
      const state = path.join(tree, "ovnfs");
      const dest = await ovnfsNew(git, state, repo, "repo-feature", "HEAD");
      await git(dest, "switch", "--quiet", "-c", "feature");
    },
    origin: async (git, tree) => {
      await buildOrigin(git, tree);
    },
    relocation: async (git, tree) => {
      const repo = await buildOrigin(git, tree);
      const old = path.join(tree, "home", "orca", "feature-s");
      await git(repo, "worktree", "add", "-q", "-b", "feature/s", old, "main");
      await git(old, "submodule", "add", "-q", "../origin.git", "sub");
      await git(old, "commit", "-q", "-m", "add sub");
    },
    plain: async (git, tree) => {
      const repo = path.join(tree, "repo");
      await git(tree, "init", "--quiet", repo);
      await commitFiles(git, repo, PLAIN_FILES);
    },
    submodule: async (git, tree) => {
      const sub = path.join(tree, "sub");
      const repo = path.join(tree, "repo");
      await git(tree, "init", "--quiet", sub);
      await commitFiles(git, sub, { "lib.txt": "lib\n" });
      await git(tree, "init", "--quiet", repo);
      await commitFiles(git, repo, PLAIN_FILES);
      await git(repo, "submodule", "--quiet", "add", "../sub", "sub");
      await git(repo, "commit", "--quiet", "-m", "add sub");
    },
  };

const OBJECTS = `${path.sep}objects${path.sep}`;

const filesWithPath = async (tree: string) => {
  const entries = await readdir(tree, { recursive: true, withFileTypes: true });

  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !file.includes(OBJECTS));

  const texts = await Promise.all(
    files.map(async (file) => await readFile(file, "utf-8"))
  );

  return files
    .filter((_file, index) => texts[index].includes(tree))
    .map((file) => path.relative(tree, file));
};

const buildTemplate = async (dir: string, name: TemplateName, git: Git) => {
  const tree = path.join(dir, name);
  const home = path.join(tree, "home");
  await Promise.all(
    ["plugin-data", "tern-config", ".local/state"].map(
      async (sub) => await mkdir(path.join(home, sub), { recursive: true })
    )
  );
  await mkdir(path.join(home, "tern-wt"), { mode: 0o700 });
  await writeFile(path.join(home, ".gitconfig"), GIT_CONFIG);
  await BUILDS[name](git, tree);
  const files = await filesWithPath(tree);
  await writeFile(path.join(dir, `${name}.paths.json`), JSON.stringify(files));
};

/** The prefix of the folder in the temp folder that holds the templates and the copies of one run. */
export const TEMPLATES_PREFIX = "tern-wt-templates-";

/** The age after which a templates folder in the temp folder belongs to a run that stopped before its teardown. */
export const STALE_MS = 6 * 60 * 60 * 1000;

/**
 * The names of the templates folders of stopped runs: folders of the current user (`own`), not symbolic links, with {@link TEMPLATES_PREFIX},
 * older than {@link STALE_MS}.
 */
export const staleFolders = (
  entries: { ageMs: number; folder: boolean; name: string; own: boolean }[]
) =>
  entries
    .filter(({ folder, own }) => own && folder)
    .flatMap(({ ageMs, name }) =>
      name.startsWith(TEMPLATES_PREFIX) && ageMs > STALE_MS ? [name] : []
    );

/**
 * Starts one detached shell at the lowest CPU priority that removes each folder of `dirs`, and when a folder stays, gives the
 * owner back its permissions on it (a test can make a folder of mode 000) and removes it again. Nothing waits for it.
 *
 * @param dirs - The folders to remove.
 * @returns The shell process.
 */
export const removeDetached = (dirs: string[]) => {
  const child = spawn(
    "/usr/bin/nice",
    [
      "-n",
      "19",
      "/bin/sh",
      "-c",
      'rm -rf -- "$@" 2>/dev/null || { chmod -R u+rwX -- "$@"; rm -rf -- "$@"; }',
      "sh",
      ...dirs,
    ],
    { detached: true, stdio: "ignore" }
  );

  child.unref();

  return child;
};

/**
 * Starts the removal of each templates folder of a stopped run that is a direct child of `tmp` ({@link staleFolders}). It reads the
 * entries with no symbolic link followed.
 *
 * @param tmp - The temp folder.
 * @returns The removal process, or null when no folder is stale.
 */
export const removeStale = async (tmp: string) => {
  const names = await readdir(tmp);
  const now = Date.now();

  const listed = names
    .filter((name) => name.startsWith(TEMPLATES_PREFIX))
    .flatMap((name) => {
      const stat = lstatSync(path.join(tmp, name), { throwIfNoEntry: false });

      return stat
        ? [
            {
              ageMs: now - stat.mtimeMs,
              folder: stat.isDirectory(),
              own: stat.uid === process.getuid?.(),
              name,
            },
          ]
        : [];
    });

  const stale = staleFolders(listed);

  return stale.length > 0
    ? removeDetached(stale.map((name) => path.join(tmp, name)))
    : null;
};

const build = async () => {
  const tmp = await realpath(tmpdir());
  await removeStale(tmp);
  const dir = await mkdtemp(path.join(tmp, TEMPLATES_PREFIX));

  const gitEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !LEAKY_ENV.test(key))
  );

  const execPath = await gitRunner("git", () => gitEnv)(".", "--exec-path");
  const realGit = await realpath(path.join(execPath.trim(), "git"));
  await mkdir(path.join(dir, "bin"));
  await mkdir(path.join(dir, "stubs"));
  await symlink(realGit, path.join(dir, "bin", "git"));
  await symlink(execPath.trim(), path.join(dir, "git-core"));
  await symlink(
    path.resolve(import.meta.dirname, "../../bin/tern-wt"),
    path.join(dir, "bin", "tern-wt")
  );
  await Promise.all(
    FAKES.map(async (name) => {
      const stub = path.join(dir, "stubs", name);
      await writeFile(
        stub,
        `#!/bin/sh\necho "${name}: no fake" >&2\nexit 127\n`
      );
      await chmod(stub, 0o755);
    })
  );
  await writeFile(path.join(dir, "gitconfig"), GIT_CONFIG);

  const env = {
    ...gitEnv,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_GLOBAL: path.join(dir, "gitconfig"),
    GIT_CONFIG_KEY_0: "init.templateDir",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_VALUE_0: "",
    HOME: dir,
  };

  const git = gitRunner(realGit, () => env);

  const names: TemplateName[] = [
    "plain",
    "origin",
    "submodule",
    "checkout",
    "relocation",
  ];

  await Promise.all(
    names.map(async (name) => {
      await buildTemplate(dir, name, git);
    })
  );

  return dir;
};

/**
 * Builds the templates one time for the run (Vitest runs the global setup of the root config one time for all projects), after it starts the
 * removal of the templates folders of stopped runs. Each test file removes its copies when it ends. At the end it starts the removal of the
 * templates and of each copy left in their folder, which the run does not wait for: no test pays for the removal of a copy.
 *
 * @param project - The test project that gets the folder of the templates.
 * @returns The teardown that deletes the templates.
 */
export default async function setup(project: TestProject) {
  const dir = await build();
  project.provide("templates", dir);

  return () => {
    removeDetached([dir]);
  };
}
