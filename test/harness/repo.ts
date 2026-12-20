import {
  constants,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, inject, vi } from "vite-plus/test";

import { main } from "@/cli/cli.ts";

import { gitRunner, LEAKY_ENV } from "./global-setup.ts";
import type { TemplateName } from "./global-setup.ts";
import { harnessState } from "./tools.ts";

/** A JSON value. */
export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

/** What {@link Repo.cli} returns: the exit code, the parsed `stdout` (null when it is not JSON), and the raw `stdout` and `stderr`. */
export interface CliRun {
  code: number;
  json: Json;
  stdout: string;
  stderr: string;
}

/** A copy of a template: its folder, the env vars of a run in it, its `HOME` and its main checkout. */
export interface TemplateCopy {
  dir: string;
  env: Record<string, string | undefined>;
  home: string;
  root: string;
}

/** The `HOME` of one test with the env vars of the test pointed into it, and the CLI of this process. */
export interface Home {
  /** The `HOME` of the test. It holds the global git config and the tern-wt, Tern and plugin folders. */
  home: string;
  /** Runs the CLI in this process with an empty standard input. */
  cli: (...argv: string[]) => Promise<CliRun>;
  /** Runs the CLI in this process with `input` on its standard input. */
  cliWith: (input: string, ...argv: string[]) => Promise<CliRun>;
  /** Writes `value` as the options file of the test. */
  config: (value: Record<string, Json>) => void;
}

/** A copy of a template for one test, with the env vars of the test pointed into it. */
export interface Repo extends Home {
  /** The main checkout `repo/` of the copy. */
  root: string;
  /** Runs real git in `root` and returns its standard output. Rejects when git fails. */
  git: (...args: string[]) => Promise<string>;
}

const TOOL_ENV = new Map([
  ["omp", "TERN_WT_OMP"],
  ["ovnfs", "TERN_WT_OVNFS"],
]);

const git = gitRunner("git", () => process.env);
const pathFiles = new Map<TemplateName, string[]>();

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/contract");

/**
 * Points `origin` of the copy of the template `origin` at `git@github.com:me/repo.git`, and serves that URL from the bare `origin.git` of
 * the copy through `GIT_SSH_COMMAND`, so a fetch or a push works with no network.
 */
export const useGithubOrigin = async (repo: Repo) => {
  const served = path.join(repo.home, "github");
  mkdirSync(path.join(served, "me"), { recursive: true });
  symlinkSync(
    path.join(path.dirname(repo.root), "origin.git"),
    path.join(served, "me", "repo.git")
  );
  vi.stubEnv(
    "GIT_SSH_COMMAND",
    `sh -c 'for a; do c=$a; done; cd ${served} && eval "git \${c#git-}"' ssh`
  );
  await repo.git("remote", "set-url", "origin", "git@github.com:me/repo.git");
};

/** The contract fixture `test/fixtures/contract/<name>.json` with each `{{key}}` replaced by `vars[key]`. */
export const contract = (name: string, vars: Record<string, string>) => {
  const text = readFileSync(path.join(FIXTURES, `${name}.json`), "utf-8");

  // SAFETY: each contract fixture is a JSON document, and each placeholder is in a JSON string.
  return JSON.parse(
    text.replaceAll(/\{\{(?<key>\w+)\}\}/gu, (_match, key: string) => vars[key])
  ) as Json;
};

const parseJson = (text: string) => {
  try {
    // SAFETY: JSON.parse returns only JSON values.
    return JSON.parse(text) as Json;
  } catch {
    return null;
  }
};

const cliWith = async (input: string, ...argv: string[]) => {
  const { code, stderr, stdout } = await main(argv, () => input);

  return { json: parseJson(stdout), code, stderr, stdout };
};

const homeTools = (home: () => string) => ({
  cliWith,
  cli: async (...argv: string[]) => await cliWith("", ...argv),
  config: (value: Record<string, Json>) => {
    writeFileSync(
      path.join(home(), "plugin-data", "config.json"),
      JSON.stringify(value)
    );
  },
});

const COPY = {
  mode: constants.COPYFILE_FICLONE,
  recursive: true,
  verbatimSymlinks: true,
} as const;

const filesToRewrite = (templates: string, template: TemplateName) => {
  const cached = pathFiles.get(template);

  if (cached) {
    return cached;
  }

  const file = path.join(templates, `${template}.paths.json`);
  // SAFETY: the global setup writes this file as a JSON array of relative paths.
  const files = JSON.parse(readFileSync(file, "utf-8")) as string[];
  pathFiles.set(template, files);

  return files;
};

/**
 * Copies the template `template` to a new folder and rewrites its absolute paths. It changes no env var, so `it.concurrent` rows can use it.
 * The global setup deletes the copy at the end of the run.
 *
 * @param template - The template to copy.
 * @returns The folder of the copy, its main checkout, its `HOME`, and the env vars of a test in it. A key with the value undefined is unset.
 */
export const copyTemplate = async (template: TemplateName) => {
  const templates = inject("templates");
  const source = path.join(templates, template);
  const dir = await mkdtemp(path.join(templates, "t-"));
  await cp(source, dir, COPY);
  await Promise.all(
    filesToRewrite(templates, template).map(async (file) => {
      const text = await readFile(path.join(dir, file), "utf-8");
      await writeFile(path.join(dir, file), text.replaceAll(source, dir));
    })
  );

  return {
    dir,
    env: testEnv(templates, dir),
    home: path.join(dir, "home"),
    root: path.join(dir, "repo"),
  };
};

const testEnv = (templates: string, dir: string) => {
  const home = path.join(dir, "home");

  const leaky = Object.keys(process.env).filter(
    (name) => LEAKY_ENV.test(name) && name !== "GIT_CEILING_DIRECTORIES"
  );

  const env: TemplateCopy["env"] = {
    ...Object.fromEntries(leaky.map((name) => [name, undefined])),
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    GIT_EXEC_PATH: path.join(templates, "git-core"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_SSH_COMMAND: "false",
    HOME: home,
    PATH: [
      path.join(templates, "bin"),
      path.join(templates, "stubs"),
      process.env.PATH,
    ].join(path.delimiter),
    TERN_BIN: path.join(templates, "stubs", "tern"),
    TERN_CONFIG_DIR: path.join(home, "tern-config"),
    TERN_EXE: "",
    TERN_PANE: "",
    TERN_PLUGIN_DATA: path.join(home, "plugin-data"),
    TERN_WT_HOME: path.join(home, "tern-wt"),
    TERN_WT_OMP: path.join(home, "no-omp"),
    TERN_WT_OVNFS: path.join(home, "no-ovnfs"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
  };

  return env;
};

const useCopy = (
  make: () => Promise<TemplateCopy>,
  hold: (copy: TemplateCopy) => void
) => {
  const stubs = path.join(inject("templates"), "stubs");
  let dir = "";

  beforeEach(async () => {
    const copy = await make();
    ({ dir } = copy);
    hold(copy);

    for (const [name, value] of Object.entries(copy.env)) {
      vi.stubEnv(name, value);
    }

    harnessState.active = true;
    harnessState.onFake = (name) => {
      const variable = TOOL_ENV.get(name);

      if (variable !== undefined) {
        vi.stubEnv(variable, path.join(stubs, name));
      }
    };

    for (const name of harnessState.fakes.keys()) {
      harnessState.onFake(name);
    }
  });

  afterEach(async () => {
    harnessState.active = false;
    harnessState.onFake = null;
    vi.unstubAllEnvs();
    await rm(dir, { force: true, recursive: true });
  });
};

/**
 * Gives each test of the file its own copy of the template `template`, made in `beforeEach` and deleted in `afterEach`, with the env of
 * {@link copyTemplate}. While the copy is in use, a process of `gh`, `omp`, `ovnfs`, `tern`, `ps` or `pgrep` with no fake exits 127, and omp
 * and ovnfs are not found until a test fakes them. Git uses no network: ssh runs `false`, and git refuses the `https`, `http` and `git`
 * transports, so a test that forgets {@link useGithubOrigin} fails at once.
 *
 * @param template - The template to copy.
 * @returns The repo of the current test. Read its fields in a test or a hook.
 */
export const useRepo = (template: TemplateName) => {
  const repo: Repo = {
    ...homeTools(() => repo.home),
    git: async (...args) => await git(repo.root, ...args),
    home: "",
    root: "",
  };

  useCopy(
    async () => await copyTemplate(template),
    (copy) => {
      repo.home = copy.home;
      repo.root = copy.root;
    }
  );

  return repo;
};

/**
 * Gives each test of the file its own `HOME`, a copy of the `home/` folder of the templates with no repository, and the env of
 * {@link useRepo}. It costs a fraction of a template copy, so tests that start no git in a repository use it.
 *
 * @returns The home of the current test. Read its fields in a test or a hook.
 */
export const useHome = () => {
  const home: Home = { ...homeTools(() => home.home), home: "" };

  useCopy(
    async () => {
      const templates = inject("templates");
      const dir = await mkdtemp(path.join(templates, "h-"));
      const copy = path.join(dir, "home");
      await cp(path.join(templates, "plain", "home"), copy, COPY);

      return { dir, env: testEnv(templates, dir), home: copy, root: "" };
    },
    (copy) => {
      home.home = copy.home;
    }
  );

  return home;
};
