import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { fetchedLately } from "@/commands/create/plan.ts";
import type { Config } from "@/config/config.ts";
import {
  isUnder,
  worktreeOwner,
  worktreePath,
  worktreeRoot,
} from "@/config/paths/paths.ts";
import type { WorktreeOwner, WorktreeRoot } from "@/config/paths/paths.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import type { RunResult } from "@/core/proc/proc.ts";
import { nameWithOwner } from "@/core/repo-ref/repo-ref.ts";
import { fetchOrigin, gitAt, lines } from "@/git/git.ts";
import {
  linkedGitDirOf,
  mainCheckoutOf,
  readLayout,
} from "@/git/layout/layout.ts";
import { parseWorktrees } from "@/git/worktrees/worktrees.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";
import { defaultBranch, gh, readOrigin } from "@/github/github.ts";
import type { GhPullRequest, Origin } from "@/github/github.ts";
import { chooseIssueBranch } from "@/github/issue.ts";
import type { IssueSource } from "@/github/issue.ts";
import { ompSettings } from "@/omp/omp.ts";
import { checkoutBackend, managedHeads, sourceDirOf } from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

/** What `create` starts from: a branch, with `isNew` true for `--new`, a pull request number, or an issue. */
export type Source =
  | { branch: string; isNew: boolean }
  | { pr: string }
  | IssueSource;

/** The branch, the pull request and the path of the worktree. `ompPrBranch` is `pr-<n>` for a same-repository pull request, else null. */
export interface Target {
  branch: string;
  forkPr: string | null;
  isNew: boolean;
  ompPrBranch: string | null;
  path: string;
  pr: string | null;
}

/** A worktree of the repository with its {@link WorktreeOwner}, and `atTarget`, true when its path is the path of the target. */
export interface ListedWorktree extends Worktree {
  atTarget: boolean;
  owner: WorktreeOwner;
}

/** A managed checkout of the repository with the branch of its HEAD, null when HEAD is detached. */
export interface ManagedCheckout {
  branch: string | null;
  name: string;
  path: string;
}

/**
 * Everything that the plan of `create` needs to know. `clone` is the omp binary in omp clone mode, else null. `ovnfs` is the
 * ovnfs binary when ovnfs makes the worktrees, else null. `managed` lists the managed checkouts of the repository.
 * `defaultBranch` contains the error instead of the name when `create` cannot read the default branch. `ompPrHeadRef` is null
 * when the key is not set or cannot be read. `pool` is the pool worktree of the repository with its detached HEAD, or null.
 * `refCommits` maps `origin/<branch>`, and the branch of `origin/HEAD` as `origin/<name>`, to their commits.
 */
export interface CreateFacts {
  checkouts: OvnfsCheckout[];
  clone: string | null;
  commonDir: string;
  defaultBranch: string | CliError;
  fetchWarning: string | null;
  gitmodules: boolean;
  local: boolean;
  managed: ManagedCheckout[];
  ompPrHeadRef: string | null;
  origin: Origin;
  ovnfs: string | null;
  pool: { head: string; path: string } | null;
  refCommits: ReadonlyMap<string, string>;
  remote: boolean;
  root: string;
  target: Target;
  targetTaken: boolean;
  validName: boolean;
  warnings: string[];
  worktrees: ListedWorktree[];
  wtRoot: WorktreeRoot;
}

/** The path of the pool worktree of the main checkout `root`: `<worktree root>/.pool/<repo>`. */
export const poolPath = (wtRoot: WorktreeRoot, root: string) =>
  path.join(wtRoot.dir, ".pool", path.basename(root));

const ORIGIN_REFS = "refs/remotes/origin/";

const readRefs = async (dir: string, branch: string) => {
  const local = `refs/heads/${branch}`;
  const remote = `${ORIGIN_REFS}${branch}`;
  const head = `${ORIGIN_REFS}HEAD`;

  const [output, validName] = await Promise.all([
    gitAt(dir).run([
      "for-each-ref",
      "--format=%(refname) %(objectname) %(symref)",
      local,
      remote,
      head,
    ]),
    gitAt(dir).ok(["check-ref-format", "--branch", branch]),
  ]);

  const refs = new Map(
    lines(output.stdout).map((line) => {
      const [name, commit, symref] = line.split(" ");

      return [name, { commit, symref: symref.slice(ORIGIN_REFS.length) }];
    })
  );

  const originHead = refs.get(head);
  const onOrigin = refs.get(remote);
  const commits = new Map<string, string>();

  if (onOrigin !== undefined) {
    commits.set(`origin/${branch}`, onOrigin.commit);
  }

  if (originHead !== undefined) {
    commits.set(`origin/${originHead.symref}`, originHead.commit);
  }

  return {
    local: refs.has(local),
    originHead: originHead?.symref ?? "",
    remote: refs.has(remote),
    commits,
    validName,
  };
};

const readPool = async (pool: string) => {
  const gitDir = linkedGitDirOf(pool);

  if (gitDir === null) {
    return null;
  }

  const head = path.join(gitDir, "HEAD");
  let text: string;

  try {
    text = readFileSync(head, "utf-8").trim();
  } catch {
    return null;
  }

  if (!text.startsWith("ref: ")) {
    return { head: text, path: pool };
  }

  const read = await gitAt(pool).run(["rev-parse", "--verify", "HEAD"]);

  return { head: read.stdout.trim(), path: pool };
};

const readFetchHead = (file: string) => {
  const stat = statSync(file, { throwIfNoEntry: false });

  return stat
    ? {
        ageMs: Date.now() - stat.mtimeMs,
        read: () => readFileSync(file, "utf-8"),
      }
    : null;
};

const pullRequestTarget = async (origin: Origin, pr: string) => {
  if (origin.github === null) {
    throw badArgs("--pr needs a GitHub origin");
  }

  const view = await gh.must([
    "pr",
    "view",
    pr,
    "--repo",
    nameWithOwner(origin.github),
    "--json",
    "number,headRefName,isCrossRepository",
  ]);

  // SAFETY: `gh pr view --json` prints the fields that its `--json` flag names.
  const { headRefName, isCrossRepository } = JSON.parse(view) as Pick<
    GhPullRequest,
    "headRefName" | "isCrossRepository"
  >;

  return isCrossRepository
    ? { branch: `pr-${pr}`, forkPr: pr, isNew: false, ompPrBranch: null, pr }
    : {
        branch: headRefName,
        forkPr: null,
        isNew: false,
        ompPrBranch: `pr-${pr}`,
        pr,
      };
};

const branchTarget = async (
  source: Exclude<Source, { pr: string }>,
  checkouts: OvnfsCheckout[],
  config: Config
) => {
  const { branch, isNew } =
    "issue" in source
      ? await chooseIssueBranch(source, checkouts, config)
      : source;

  return { branch, isNew, forkPr: null, ompPrBranch: null, pr: null };
};

const readDefault = async (
  root: string,
  origin: Origin,
  main: Worktree,
  originHead: string
) => {
  if (originHead !== "") {
    return originHead;
  }

  if (origin.github === null) {
    return main.branch ?? "";
  }

  try {
    return await defaultBranch(root, origin.github);
  } catch (error) {
    // SAFETY: `defaultBranch` throws a CliError only.
    return error as CliError;
  }
};

const readHeadRef = async (root: string, branch: string | null) => {
  if (branch === null) {
    return null;
  }

  const result = await gitAt(root).run([
    "config",
    "--get",
    `branch.${branch}.ompPrHeadRef`,
  ]);

  return result.status === 0 ? result.stdout.trim() : null;
};

const locate = async (dir: string) => {
  const layout = await readLayout(dir);
  const root = mainCheckoutOf(layout);

  if (root === null) {
    throw new CliError("not_a_repo", `${dir} is not in a git repository`);
  }

  return { commonDir: layout.commonDir, root };
};

const listWorktrees = (
  listed: RunResult,
  root: string,
  wtRoot: WorktreeRoot,
  target: string
) => {
  if (listed.status !== 0) {
    throw new CliError("git_failed", listed.stderr.trim());
  }

  return parseWorktrees(listed.stdout, root, wtRoot.dir).map((worktree) => ({
    ...worktree,
    atTarget: isUnder(worktree.path, target) && isUnder(target, worktree.path),
    owner: worktreeOwner(wtRoot, root, worktree.path),
  })) satisfies ListedWorktree[];
};

const readTarget = async (
  source: Source,
  origin: Origin,
  fetching: Promise<string | null>,
  checkouts: OvnfsCheckout[],
  config: Config
) =>
  "pr" in source
    ? await pullRequestTarget(origin, source.pr)
    : await fetching.then(
        async () => await branchTarget(source, checkouts, config)
      );

const startReads = (dir: string, named: string | null) => {
  const reads = {
    early: named === null ? null : readRefs(dir, named),
    listing: gitAt(dir).run(["worktree", "list", "--porcelain", "-z"]),
    located: locate(dir),
    origin: readOrigin(dir),
  };

  void Promise.allSettled([reads.located]);

  return reads;
};

/**
 * Reads the facts of a `create` run, and runs independent reads at the same time. If the repository has an `origin`, a pull
 * request or an issue always fetches it, and a `--branch` source fetches it unless {@link fetchedLately} finds a recent fetch.
 * Errors are thrown in the order of the reads: `ovnfs_failed`, `not_a_repo`, `omp_failed`, then the errors of the target.
 *
 * @param input - `repo`, a folder in the repository, and the branch, the pull request or the issue of the run.
 * @param config - The values of the options file.
 * @param loadCheckouts - Lists the ovnfs checkouts once for the run.
 * @returns The facts of the run.
 */
export const gatherCreate = async (
  input: { repo: string; source: Source },
  config: Config,
  loadCheckouts: () => Promise<OvnfsCheckout[]>
) => {
  const { source } = input;
  const ovnfs = checkoutBackend(config);
  const named = "branch" in source ? source.branch : null;
  const guessed = startReads(input.repo, named);
  const checkouts = await loadCheckouts();
  const dir = sourceDirOf(checkouts, input.repo);

  const { early, listing, origin, located } =
    dir === input.repo ? guessed : startReads(dir, named);

  const { commonDir, root } = await located;
  const managed = managedHeads(checkouts, root);

  const [wtRoot, probe, read] = await Promise.all([
    worktreeRoot(),
    ompSettings(root),
    origin,
  ]);

  const fetches =
    read.present &&
    (named === null ||
      !fetchedLately(
        readFetchHead(path.join(commonDir, "FETCH_HEAD")),
        read.url
      ));

  const fetching = fetches ? fetchOrigin(root, true) : Promise.resolve(null);

  const [settled] = await Promise.allSettled([
    readTarget(source, read, fetching, checkouts, config),
    fetching,
  ]);

  if (settled.status === "rejected") {
    throw settled.reason;
  }

  const base = settled.value;
  const fetchWarning = await fetching;

  const target = {
    ...base,
    path: worktreePath(wtRoot, path.basename(root), base.branch),
  };

  const [refs, listed, managedRead, ompPrHeadRef, pool] = await Promise.all([
    (fetches ? null : early) ?? readRefs(root, base.branch),
    listing,
    managed,
    readHeadRef(root, base.ompPrBranch),
    readPool(poolPath(wtRoot, root)),
  ]);

  const worktrees = listWorktrees(listed, root, wtRoot, target.path);
  const needsDefault = base.isNew || base.forkPr !== null;

  return {
    checkouts,
    commonDir,
    fetchWarning,
    ompPrHeadRef,
    ovnfs,
    pool,
    root,
    target,
    worktrees,
    wtRoot,
    clone: probe.settings?.clone === true ? probe.omp : null,
    defaultBranch: needsDefault
      ? await readDefault(root, read, worktrees[0], refs.originHead)
      : refs.originHead,
    gitmodules: existsSync(path.join(root, ".gitmodules")),
    local: refs.local,
    managed: managedRead,
    origin: read,
    refCommits: refs.commits,
    remote: refs.remote,
    validName: refs.validName,
    targetTaken:
      lstatSync(target.path, { throwIfNoEntry: false }) !== undefined,
    warnings: [probe.warning, fetchWarning].filter((line) => line !== null),
  } satisfies CreateFacts;
};
