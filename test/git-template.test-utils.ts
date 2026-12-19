import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll } from "vite-plus/test";

import { buildRepo } from "../scripts/repo.fixture.ts";
import type { Git } from "../scripts/repo.fixture.ts";

/** The failure of a program that a helper runs, with the error code of the CLI for that program. */
export class ProgramError extends Error {
  readonly code: string;

  /**
   * Makes the failure of a program.
   *
   * @param code - The error code of the CLI for the program.
   * @param message - The command, its exit status and its standard error.
   */
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProgramError";
    this.code = code;
  }
}

/**
 * Runs `file` with `args` and returns its standard output. Throws a {@link ProgramError} with `code` when it exits with a status other than 0.
 *
 * @param file - The program to run.
 * @param args - The arguments of the program.
 * @param code - The error code of the failure.
 * @param env - The environment of the program. Without it, the program gets the environment of the test.
 * @returns The standard output of the program.
 */
export const runMust = async (
  file: string,
  args: string[],
  code: string,
  env?: NodeJS.ProcessEnv
) => {
  const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    stdout.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk);
  });
  await once(child, "close");

  if (child.exitCode !== 0) {
    throw new ProgramError(
      code,
      `${file} ${args.join(" ")} exited ${String(child.exitCode)}: ${Buffer.concat(stderr).toString()}`
    );
  }

  return Buffer.concat(stdout).toString();
};

/** The global git config of a sandbox: git runs no background maintenance in a test repository. */
export const GIT_CONFIG =
  "[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n[receive]\n\tautogc = false\n";

/** The git setting that lets a test add a submodule from a local folder. */
export const ALLOW_FILE_PROTOCOL = "protocol.file.allow=always";

/** The environment variables that can point a git of a test at a different repository or config. A sandbox clears them. */
export const GIT_ENV_VARS = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
] as const;

/** The author and committer of each commit in a test. */
export const GIT_IDENTITY = {
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
} as const;

const TEMP_ROOT = realpathSync(tmpdir());

const execPath = await runMust("git", ["--exec-path"], "git_failed");

/**
 * The git binary that `git` on `PATH` runs. A sandbox puts it first on `PATH`, so each git call of a test skips a wrapper, for example the
 * `xcrun` shim of macOS.
 */
export const REAL_GIT = realpathSync(path.join(execPath.trim(), "git"));

const GIT_ENV_NAMES: ReadonlySet<string> = new Set(GIT_ENV_VARS);

const BASE_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !GIT_ENV_NAMES.has(name))
);

const templateGit = (config: string) =>
  (async (cwd: string, ...args: string[]) =>
    await runMust(REAL_GIT, ["-C", cwd, ...args], "git_failed", {
      ...BASE_ENV,
      ...GIT_IDENTITY,
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: "1",
    })) satisfies Git;

/** A set of git repositories that a test file builds one time and each test copies. */
export interface Template {
  /** The name of the template, one for each `build`. */
  name: string;
  /** Builds the repositories in the folder `tree` with `git`, which runs with no sandbox of a test. */
  build: (tree: string, git: Git) => Promise<void>;
}

interface Built {
  tree: string;
  master: string;
}

const built = new Map<string, Promise<Built>>();

afterAll(async () => {
  const results = await Promise.allSettled(built.values());
  built.clear();

  for (const result of results) {
    if (result.status === "fulfilled") {
      rmSync(path.dirname(result.value.tree), {
        force: true,
        recursive: true,
      });
    }
  }
});

const UNSAFE_LABEL = /[^\w-]/gu;

const buildTemplate = async ({ build, name }: Template) => {
  const holder = mkdtempSync(
    path.join(TEMP_ROOT, `twt-template-${name.replaceAll(UNSAFE_LABEL, "-")}-`)
  );

  const config = path.join(holder, "gitconfig");
  const tree = path.join(holder, "tree");
  const master = path.join(holder, "master");
  writeFileSync(config, GIT_CONFIG);
  mkdirSync(tree);
  await build(tree, templateGit(config));
  renameSync(tree, master);

  const result: Built = { master, tree };

  return result;
};

const builtOf = async (template: Template) => {
  let result = built.get(template.name);

  if (!result) {
    result = buildTemplate(template);
    built.set(template.name, result);
  }

  return await result;
};

/**
 * Tells if the test file built or started to build `template`.
 *
 * @param template - The template to look up.
 * @returns True after the first {@link prepareTemplate} or copy of `template` in the test file.
 */
export const isPrepared = (template: Template) => built.has(template.name);

/**
 * Builds `template` when the test file has no build of it. Call it in `beforeAll`, so that no test pays for the build.
 *
 * @param template - The template to build.
 */
export const prepareTemplate = async (template: Template) => {
  await builtOf(template);
};

const copyTree = (master: string, dest: string) => {
  cpSync(master, dest, {
    mode: constants.COPYFILE_FICLONE,
    recursive: true,
    verbatimSymlinks: true,
  });
};

const PATH_FILES: ReadonlySet<string> = new Set(["config", ".git", "gitdir"]);

/**
 * Copies `template` into the folder `dest`. The first call in a test file builds the template, and each subsequent call copies it. The copy
 * gets its own paths in each git config and git file. Use it only for a template with no path of the template in its commits.
 *
 * @param template - The template to copy.
 * @param dest - The folder that gets the copy.
 */
export const copyTemplate = async (template: Template, dest: string) => {
  const { master, tree } = await builtOf(template);
  copyTree(master, dest);

  for (const entry of readdirSync(dest, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isFile() && PATH_FILES.has(entry.name)) {
      const file = path.join(entry.parentPath, entry.name);
      const text = readFileSync(file, "utf-8");

      if (text.includes(tree)) {
        writeFileSync(file, text.replaceAll(`${tree}/`, `${dest}/`));
      }
    }
  }
};

/**
 * Copies `template` to the folder that it was built in, and returns that folder. The first call in a test file builds the template, and each
 * subsequent call copies it. Thus a path in a commit of the template, for example a submodule URL in `.gitmodules`, names the copy. The
 * caller removes the folder before the next call.
 *
 * @param template - The template to copy.
 * @returns The folder of the copy.
 */
export const restoreTemplate = async (template: Template) => {
  const { master, tree } = await builtOf(template);

  if (existsSync(tree)) {
    throw new Error(
      `the template ${template.name} is in use: place it once in each test`
    );
  }

  copyTree(master, tree);

  return tree;
};

const PLAIN_REPO: Template = {
  build: async (tree, git) => {
    await buildRepo(git, tree, "repo", "test\n");
  },
  name: "repo",
};

const pushedTemplate = (pushed: readonly string[]) =>
  ({
    build: async (tree: string, git: Git) => {
      await copyTemplate(PLAIN_REPO, tree);
      await git(
        path.join(tree, "repo"),
        "push",
        "--quiet",
        "origin",
        ...pushed.map((branch) => `main:refs/heads/${branch}`)
      );
    },
    name: ["repo", ...pushed].join(" "),
  }) satisfies Template;

/**
 * The template of a repository fixture: `origin.git` and its clone `repo`, with one commit on `main`, and each branch of `pushed` on `origin`
 * at that commit, as a push of the clone makes it.
 *
 * @param pushed - The branches that `origin` gets.
 * @returns The template.
 */
export const repoTemplate = (pushed: readonly string[]) =>
  pushed.length === 0 ? PLAIN_REPO : pushedTemplate(pushed);

/**
 * Copies the template of a repository fixture into the folder `base`: `origin.git` and its clone `name`, with each branch of `pushed` on
 * `origin`. Returns the folder of the clone.
 *
 * @param base - The folder that gets `origin.git` and the clone.
 * @param name - The name of the clone folder.
 * @param pushed - The branches that `origin` gets at the commit of `main`.
 * @returns The folder of the clone.
 */
export const copyRepo = async (
  base: string,
  name: string,
  pushed: readonly string[]
) => {
  await copyTemplate(repoTemplate(pushed), base);
  const dir = path.join(base, name);
  renameSync(path.join(base, "repo"), dir);

  return dir;
};

/**
 * Copies the template of a repository fixture into the new folder `name` of `tree`, as {@link copyRepo} does. Returns the folders of the clone
 * and of `origin.git`.
 *
 * @param tree - The folder that gets the folder `name`.
 * @param name - The name of the new folder and of the clone folder in it.
 * @param pushed - The branches that `origin` gets at the commit of `main`.
 * @returns The folders of the clone and of `origin.git`.
 */
export const repoIn = async (
  tree: string,
  name: string,
  pushed: string[] = []
) => {
  const base = path.join(tree, name);
  mkdirSync(base);
  const dir = await copyRepo(base, name, pushed);

  return { dir, origin: path.join(base, "origin.git") };
};

/**
 * The template of the repository `aoyama/aoyama` with the branches `feature/x` and `feature/s` on `origin`. The commit of `feature/s` adds the
 * submodule `sub` of the repository `sub/sub`, and the clone is back on `main` without a local `feature/s`. Its commits hold its paths, so copy
 * it with {@link restoreTemplate}.
 */
export const SUBMODULE_BRANCH: Template = {
  build: async (tree, git) => {
    const { dir } = await repoIn(tree, "aoyama", ["feature/x"]);
    const sub = await repoIn(tree, "sub");
    await git(dir, "switch", "--quiet", "-c", "feature/s");
    await git(
      dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "add",
      sub.dir,
      "sub"
    );
    await git(dir, "commit", "--quiet", "-m", "add sub");
    await git(dir, "push", "--quiet", "origin", "feature/s");
    await git(dir, "switch", "--quiet", "main");
    await git(dir, "branch", "--quiet", "-D", "feature/s");
  },
  name: "submodule-branch",
};

/**
 * The template of a main checkout `repo/repo` with the submodule `outer`, which holds the submodule `inner`, the two initialized and pushed.
 * Its commits hold its paths, so copy it with {@link restoreTemplate}.
 */
export const NESTED_SUBMODULES: Template = {
  build: async (tree, git) => {
    const inner = await repoIn(tree, "inner");
    const outer = await repoIn(tree, "outer");
    await git(
      outer.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "add",
      inner.dir,
      "inner"
    );
    await git(outer.dir, "commit", "--quiet", "-m", "add inner");
    await git(outer.dir, "push", "--quiet", "origin", "main");
    const repo = await repoIn(tree, "repo");
    await git(
      repo.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "add",
      outer.origin,
      "outer"
    );
    await git(
      repo.dir,
      "-c",
      ALLOW_FILE_PROTOCOL,
      "submodule",
      "--quiet",
      "update",
      "--init",
      "--recursive"
    );
    await git(repo.dir, "commit", "--quiet", "-m", "add outer");
  },
  name: "nested",
};
