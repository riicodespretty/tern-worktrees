import { writeFileSync } from "node:fs";
import path from "node:path";

import {
  addFakeCheckout,
  FIXTURE_BIN,
  git,
  ovnfsLog,
  tmpRepo,
  useOvnfs,
  useSandbox,
} from "@test/sandbox.test-utils.ts";
import type { RepoFixture, Sandbox } from "@test/sandbox.test-utils.ts";

import { must } from "@/core/proc.ts";
import { gitRun } from "@/git/git.ts";

/** The sandbox, the repository and the ovnfs mount of a checkout test. */
export interface CheckoutSetup {
  sandbox: Sandbox;
  repo: RepoFixture;
  mount: string;
}

let current: CheckoutSetup | null = null;

const active = (): CheckoutSetup => {
  if (!current) {
    throw new Error("call setUpCheckout before the checkout helpers");
  }

  return current;
};

/**
 * Makes the sandbox, the repository `aoyama` with the branch `feature/x` on `origin`, and installs the fake ovnfs. Call it in `beforeEach`.
 *
 * @returns The sandbox, the repository and the folder that holds the checkouts.
 */
export const setUpCheckout = async (): Promise<CheckoutSetup> => {
  const sandbox = useSandbox();
  const repo = await tmpRepo("aoyama");
  await repo.pushBranch("feature/x");
  current = { mount: useOvnfs(), repo, sandbox };

  return current;
};

/**
 * The path of the checkout `aoyama-<slug>` in the ovnfs mount.
 *
 * @param slug - The part of the checkout name after `aoyama-`.
 * @returns The path of the checkout.
 */
export const checkoutPath = (slug: string): string =>
  path.join(active().mount, `aoyama-${slug}`);

/**
 * The `new` calls that the fake ovnfs logged.
 *
 * @returns The logged lines of the `new` calls.
 */
export const ovnfsNews = (): string[] =>
  ovnfsLog().filter((line) => line.startsWith("new "));

/**
 * The commit that `rev` names in the repository at `dir`.
 *
 * @param dir - The folder of the repository.
 * @param rev - The revision to read.
 * @returns The full commit ID.
 */
export const commit = async (dir: string, rev: string): Promise<string> => {
  const out = await git(dir, "rev-parse", rev);

  return out.trim();
};

/**
 * The local branches of the main checkout with their commits.
 *
 * @returns One line for each branch: its ref and its commit.
 */
export const localBranches = async (): Promise<string> =>
  await git(
    active().repo.dir,
    "for-each-ref",
    "--format=%(refname) %(objectname)",
    "refs/heads/"
  );

/**
 * The upstream of `branch` in the repository at `dir`.
 *
 * @param dir - The folder of the repository.
 * @param branch - The local branch.
 * @returns The upstream with a line break, or null when the branch has none.
 */
export const upstream = async (
  dir: string,
  branch: string
): Promise<string | null> => {
  const result = await gitRun(
    dir,
    "rev-parse",
    "--abbrev-ref",
    `${branch}@{upstream}`
  );

  return result.status === 0 ? result.stdout : null;
};

/** The keys of the options file that these tests write. */
export interface TestOptions {
  checkout?: string;
  setup?: Record<string, string[]>;
}

/**
 * Writes `options` as the options file of the sandbox.
 *
 * @param options - The keys of the options file.
 */
export const writeOptions = (options: TestOptions): void => {
  writeFileSync(
    path.join(active().sandbox.pluginData, "config.json"),
    JSON.stringify(options)
  );
};

/**
 * Opens a checkout with the fake ovnfs directly, as an agent or a different tool can do.
 *
 * @param dir - The folder of the repository that ovnfs opens the checkout from.
 * @param name - The name of the new checkout.
 * @param rev - The revision that the checkout starts at.
 */
export const openWithOvnfs = async (
  dir: string,
  name: string,
  rev: string
): Promise<void> => {
  await must(
    [path.join(FIXTURE_BIN, "ovnfs"), "new", dir, "--name", name, "--rev", rev],
    "ovnfs_failed"
  );
};

/**
 * Opens the checkout `aoyama-<slug>` of the main checkout with a detached HEAD, as a `create` that stopped before its branch step keeps it.
 *
 * @param slug - The part of the checkout name after `aoyama-`.
 * @returns The path of the detached checkout.
 */
export const leaveCheckout = async (slug: string): Promise<string> => {
  const { repo } = active();
  await git(repo.dir, "fetch", "--quiet", "origin");
  const dir = await addFakeCheckout(repo.dir, `aoyama-${slug}`);
  await git(dir, "switch", "--quiet", "--detach");

  return dir;
};
