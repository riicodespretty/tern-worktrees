import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

import { REPO_DIR, tempDir, useSandbox } from "@test/sandbox.test-utils.ts";
import type { Sandbox } from "@test/sandbox.test-utils.ts";
import { vi } from "vite-plus/test";

const PKG = realpathSync(REPO_DIR);

/** The target of the `tern-wt` link: the launcher of the package. */
export const binTarget = path.join(PKG, "bin", "tern-wt");

/** The target of the skill link: the skill folder of the package. */
export const skillTarget = path.join(PKG, "skills", "tern-worktrees");

/** The sandbox, the home folder and the 2 link paths of a test of `setup`. */
export interface LinksSetup {
  sandbox: Sandbox;
  home: string;
  binLink: string;
  skillLink: string;
}

let current: LinksSetup | null = null;

/**
 * Makes the sandbox and a temporary `HOME`, and gives the paths of the 2 links that `setup` makes below it. Call it in `beforeEach`.
 *
 * @returns The sandbox, the home folder and the 2 link paths.
 */
export const setUpLinks = (): LinksSetup => {
  const sandbox = useSandbox();
  const home = tempDir("home");
  vi.stubEnv("HOME", home);
  const binLink = path.join(home, ".local", "bin", "tern-wt");
  const skillLink = path.join(home, ".agents", "skills", "tern-worktrees");
  current = { binLink, home, sandbox, skillLink };

  return current;
};

/**
 * Tells if nothing is at `target`, not even a broken symbolic link.
 *
 * @param target - The path to check.
 * @returns True when nothing is at the path.
 */
export const isAbsent = (target: string): boolean => {
  try {
    lstatSync(target);

    return false;
  } catch {
    return true;
  }
};

/**
 * The `links` of the output of `setup`, with the action of each link.
 *
 * @param binAction - The action of the `tern-wt` link.
 * @param skillAction - The action of the skill link, the same as `binAction` by default.
 * @returns The 2 entries of `links`.
 */
export const expectedLinks = (
  binAction: string,
  skillAction: string = binAction
): object[] => {
  if (!current) {
    throw new Error("call setUpLinks before expectedLinks");
  }

  return [
    { action: binAction, path: current.binLink, target: binTarget },
    { action: skillAction, path: current.skillLink, target: skillTarget },
  ];
};
