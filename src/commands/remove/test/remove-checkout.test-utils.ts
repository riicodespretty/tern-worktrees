import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  git,
  ovnfsLog,
  readLog,
  tmpRepo,
  useOvnfs,
  useSandbox,
  writeTernLs,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";

/** The sandbox, the repository and the ovnfs mount of a test that removes a checkout. */
export interface CheckoutRemovalSetup {
  sandbox: Sandbox;
  repo: RepoFixture;
  mount: string;
}

let current: CheckoutRemovalSetup | null = null;

const active = (): CheckoutRemovalSetup => {
  if (!current) {
    throw new Error("call setUpCheckoutRemoval before the checkout helpers");
  }

  return current;
};

/**
 * Makes the sandbox and the repository `aoyama` with `origin/feature/x` fetched, installs the fake ovnfs, and gives the fake `tern ls` one
 * empty session. Call it in `beforeEach`.
 *
 * @returns The sandbox, the repository and the folder that holds the checkouts.
 */
export const setUpCheckoutRemoval = async (): Promise<CheckoutRemovalSetup> => {
  const sandbox = useSandbox();
  const repo = await tmpRepo("aoyama");
  await repo.pushBranch("feature/x");
  await git(repo.dir, "fetch", "--quiet", "origin");
  const mount = useOvnfs();
  writeTernLs({ work: [] });
  current = { mount, repo, sandbox };

  return current;
};

/** The name of the checkout of `feature/x`. */
export const NAME = "aoyama-feature-x";

/** The git calls that read the main checkout. Each other call in the main checkout writes to it. */
const READS = [
  "rev-parse",
  "rev-list",
  "for-each-ref",
  "remote get-url",
  "symbolic-ref",
  "branch --show-current",
  "cat-file",
  "ls-tree",
];

/**
 * Writes the options file with the teardown policy `teardown`.
 *
 * @param teardown - The teardown policy.
 */
export const setTeardown = (teardown: string): void => {
  writeFileSync(
    path.join(active().sandbox.pluginData, "config.json"),
    JSON.stringify({ teardown })
  );
};

/**
 * Opens the checkout `name` of the main checkout at its HEAD with the fake `ovnfs`, then runs `git switch <switchArgs>` in it when given.
 *
 * @param switchArgs - The arguments that `git switch` gets in the checkout.
 * @param name - The name of the checkout in the `ovnfs` mount.
 * @returns The folder of the new checkout.
 */
export const openCheckout = async (
  switchArgs: string[] = [],
  name = NAME
): Promise<string> => {
  const dir = await addFakeCheckout(active().repo.dir, name);

  if (switchArgs.length > 0) {
    await git(dir, "switch", "--quiet", ...switchArgs);
  }

  return dir;
};

/**
 * Commits in `dir` and gives the short hash of the commit.
 *
 * @param dir - The folder of the checkout that gets the commit.
 * @param message - The message of the commit.
 * @returns The short hash of the new commit.
 */
export const commitIn = async (
  dir: string,
  message = "wip"
): Promise<string> => {
  await git(dir, "commit", "--quiet", "--allow-empty", "-m", message);
  const short = await git(dir, "rev-parse", "--short", "HEAD");

  return short.trim();
};

/**
 * The refs, the status and the local config of the main checkout, without the `remote.ovnfs/` lines that ovnfs writes and removes.
 *
 * @returns The refs, the status and the local config of the main checkout, one text for each.
 */
export const mainSnapshot = async (): Promise<string[]> => {
  const { repo } = active();
  const config = await git(repo.dir, "config", "--local", "--list");

  return [
    await git(repo.dir, "for-each-ref", "--format=%(refname) %(objectname)"),
    await git(repo.dir, "status", "--porcelain", "--ignored"),
    config
      .split("\n")
      .filter((line) => !line.startsWith("remote.ovnfs/"))
      .join("\n"),
  ];
};

/**
 * The git calls in the main checkout that write to it, other than the calls for the `ovnfs/<name>` remote that ovnfs adds and removes.
 *
 * @param log - The path of the log file that holds the git calls.
 * @returns The git calls that write to the main checkout, without the `-C <dir>` part.
 */
export const mainWrites = (log: string): string[] => {
  const prefix = `-C ${active().repo.dir} `;

  return readLog(log)
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))
    .filter(
      (call) =>
        !READS.some((read) => call.startsWith(`${read} `)) &&
        !call.startsWith("remote remove ovnfs/")
    );
};

/**
 * Tells if the fake ovnfs logged an `rm` call.
 *
 * @returns True when the fake ovnfs logged an `rm` call.
 */
export const rmLogged = (): boolean =>
  ovnfsLog().some((line) => line.startsWith("rm "));
