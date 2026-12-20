import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Repo } from "@test/harness/repo.ts";
import { beforeEach, vi } from "vite-plus/test";

/** The message of the warning of a worktree with submodules, which `git worktree move` refuses, so `create` recreates it. */
export const SUBMODULE_REFUSED =
  "recreated: git worktree move refused (fatal: working trees containing submodules cannot be moved or removed)";

/**
 * The paths and the commands of the relocation tests of `repo`, a copy of the template `origin`. `withSubmodule` adds a worktree that is not
 * in the worktree root, on a new branch from `main` with the submodule `sub`, a clone of the bare `origin.git`. Each test gets its own
 * temporary folder, where relocation makes its staging folders.
 */
export const useRelocation = (repo: Repo) => {
  const tmp = () => path.join(repo.home, "tmp");

  const wt = (slug: string) =>
    path.join(repo.home, "tern-wt", "worktrees", "repo", slug);

  beforeEach(() => {
    mkdirSync(tmp());
    vi.stubEnv("TMPDIR", tmp());
  });

  const create = async (...args: string[]) =>
    await repo.cli("create", "--repo", repo.root, "--no-tab", ...args);

  const head = async (dir: string) => {
    const name = await repo.git("-C", dir, "symbolic-ref", "--short", "HEAD");

    return name.trim();
  };

  const staging = () =>
    readdirSync(tmp()).filter((name) => name.startsWith("tern-wt-carry-"));

  const outside = async (branch: string, ...flags: string[]) => {
    const dir = path.join(repo.home, "orca", branch.replaceAll("/", "-"));
    await repo.git("worktree", "add", "-q", ...flags, dir, branch);

    return dir;
  };

  const ignore = (...patterns: string[]) => {
    const file = path.join(repo.home, "ignore");
    writeFileSync(file, `${patterns.join("\n")}\n`);
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "core.excludesFile");
    vi.stubEnv("GIT_CONFIG_VALUE_0", file);
  };

  const pushBranch = async (branch: string) => {
    await repo.git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
    await repo.git("fetch", "-q", "origin");
  };

  const withSubmodule = async (branch = "feature/s") => {
    const old = await outside("main", "-b", branch);
    const source = path.join(path.dirname(repo.root), "origin.git");
    await repo.git("-C", old, "submodule", "add", "-q", source, "sub");
    await repo.git("-C", old, "commit", "-q", "-m", "add sub");

    return old;
  };

  return {
    create,
    head,
    ignore,
    outside,
    pushBranch,
    staging,
    tmp,
    withSubmodule,
    wt,
  };
};
