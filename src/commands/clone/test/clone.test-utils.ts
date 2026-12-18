import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { git, tempDir, useSandbox } from "@test/sandbox.test-utils.ts";
import type { Sandbox } from "@test/sandbox.test-utils.ts";

/** The sandbox and the clone root of a test of the GitHub repository commands. */
export interface CloneRootSetup {
  sandbox: Sandbox;
  cloneRoot: string;
}

let current: CloneRootSetup | null = null;

/**
 * Makes the sandbox and an options file with a temporary clone root. Call it in `beforeEach`.
 *
 * @returns The sandbox and the clone root.
 */
export const setUpCloneRoot = (): CloneRootSetup => {
  const sandbox = useSandbox();
  const cloneRoot = tempDir("clones");
  writeFileSync(
    path.join(sandbox.pluginData, "config.json"),
    JSON.stringify({ cloneRoot })
  );
  current = { cloneRoot, sandbox };

  return current;
};

/**
 * Makes a git repository at `dir`, with the remote `origin` at `origin` when given.
 *
 * @param dir - The folder of the new repository.
 * @param origin - The URL of `origin`.
 */
export const initRepo = async (dir: string, origin?: string): Promise<void> => {
  mkdirSync(dir, { recursive: true });
  await git(dir, "init", "--quiet");

  if (origin !== undefined) {
    await git(dir, "remote", "add", "origin", origin);
  }
};

/**
 * Makes a symbolic link to the clone root and writes it as the clone root of the options file.
 *
 * @returns The path of the link.
 */
export const useLinkedCloneRoot = (): string => {
  if (!current) {
    throw new Error("call setUpCloneRoot before useLinkedCloneRoot");
  }

  const linked = path.join(tempDir("link"), "clones");
  symlinkSync(current.cloneRoot, linked);
  writeFileSync(
    path.join(current.sandbox.pluginData, "config.json"),
    JSON.stringify({ cloneRoot: linked })
  );

  return linked;
};
