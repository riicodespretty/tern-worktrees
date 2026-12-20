import { constants, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, inject, vi } from "vite-plus/test";

// oxlint-disable-next-line no-restricted-imports -- The harness runs the CLI in process. The black-box tests start bin/tern-wt.
import { main } from "@/cli/cli.ts";

import { gitRunner, LEAKY_ENV } from "./global-setup.ts";
import type { FakeName, TemplateName } from "./global-setup.ts";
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

/** A copy of a template for one test, with the env vars of the test pointed into it. */
export interface Repo {
  /** The main checkout `repo/` of the copy. */
  root: string;
  /** The `HOME` of the test. It holds the global git config and the tern-wt, Tern and plugin folders. */
  home: string;
  /** Runs real git in `root` and returns its standard output. Rejects when git fails. */
  git: (...args: string[]) => Promise<string>;
  /** Runs the CLI in this process with an empty standard input. */
  cli: (...argv: string[]) => Promise<CliRun>;
  /** Writes `value` as the options file of the test. */
  config: (value: Record<string, Json>) => void;
}

const TOOL_ENV: Partial<Record<FakeName, string>> = {
  omp: "TERN_WT_OMP",
  ovnfs: "TERN_WT_OVNFS",
};

const git = gitRunner("git", () => process.env);
const pathFiles = new Map<TemplateName, string[]>();

const parseJson = (text: string) => {
  try {
    // SAFETY: JSON.parse returns only JSON values.
    return JSON.parse(text) as Json;
  } catch {
    return null;
  }
};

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
 * Gives each test of the file its own copy of the template `template`, made in `beforeEach` and deleted in `afterEach`. While the copy is in
 * use, a process of `gh`, `omp`, `ovnfs`, `tern`, `ps` or `pgrep` with no fake exits 127, and omp and ovnfs are not found until a test fakes them.
 *
 * @param template - The template to copy.
 * @returns The repo of the current test. Read its fields in a test or a hook.
 */
export const useRepo = (template: TemplateName) => {
  const templates = inject("templates");
  const source = path.join(templates, template);
  let dest = "";

  const repo: Repo = {
    cli: async (...argv) => {
      const { code, stderr, stdout } = await main(argv, () => "");

      return { json: parseJson(stdout), code, stderr, stdout };
    },
    config: (value) => {
      writeFileSync(
        path.join(repo.home, "plugin-data", "config.json"),
        JSON.stringify(value)
      );
    },
    git: async (...args) => await git(repo.root, ...args),
    home: "",
    root: "",
  };

  const toolPath = (name: FakeName) =>
    harnessState.fakes.has(name)
      ? path.join(templates, "stubs", name)
      : path.join(repo.home, `no-${name}`);

  beforeEach(async () => {
    dest = await mkdtemp(path.join(templates, "t-"));
    await cp(source, dest, {
      mode: constants.COPYFILE_FICLONE,
      recursive: true,
      verbatimSymlinks: true,
    });
    await Promise.all(
      filesToRewrite(templates, template).map(async (file) => {
        const text = await readFile(path.join(dest, file), "utf-8");
        await writeFile(path.join(dest, file), text.replaceAll(source, dest));
      })
    );
    repo.root = path.join(dest, "repo");
    repo.home = path.join(dest, "home");

    const env = {
      GIT_CONFIG_GLOBAL: path.join(repo.home, ".gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      HOME: repo.home,
      PATH: `${path.join(templates, "bin")}${path.delimiter}${process.env.PATH ?? ""}`,
      TERN_BIN: path.join(templates, "stubs", "tern"),
      TERN_CONFIG_DIR: path.join(repo.home, "tern-config"),
      TERN_EXE: "",
      TERN_PANE: "",
      TERN_PLUGIN_DATA: path.join(repo.home, "plugin-data"),
      TERN_WT_HOME: path.join(repo.home, "tern-wt"),
      TERN_WT_OMP: toolPath("omp"),
      TERN_WT_OVNFS: toolPath("ovnfs"),
      XDG_STATE_HOME: path.join(repo.home, ".local", "state"),
    };

    for (const name of Object.keys(process.env)) {
      if (LEAKY_ENV.test(name)) {
        vi.stubEnv(name, undefined);
      }
    }

    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value);
    }

    harnessState.active = true;
    harnessState.onFake = (name) => {
      const variable = TOOL_ENV[name];

      if (variable !== undefined) {
        vi.stubEnv(variable, toolPath(name));
      }
    };
  });

  afterEach(async () => {
    harnessState.active = false;
    harnessState.onFake = null;
    vi.unstubAllEnvs();
    await rm(dest, { force: true, recursive: true });
  });

  return repo;
};
