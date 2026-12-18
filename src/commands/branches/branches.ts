import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { worktreeOwner, worktreeRoot } from "@/config/paths.ts";
import type {
  WorktreeKind,
  WorktreeOwner,
  WorktreeRoot,
} from "@/config/paths.ts";
import { CliError } from "@/core/proc.ts";
import type { GithubRepoRef } from "@/core/repo-ref.ts";
import { fetchOrigin, gitMust, worktrees } from "@/git/git.ts";
import type { Worktree } from "@/git/git.ts";
import { requireRepoRoot } from "@/git/layout.ts";
import {
  defaultBranch,
  listPullRequests,
  readOrigin,
} from "@/github/github.ts";
import {
  checkoutHeads,
  knownCheckouts,
  managedCheckouts,
  sourceDirOf,
} from "@/ovnfs/ovnfs.ts";
import type { CheckoutHead } from "@/ovnfs/ovnfs.ts";

/** An open pull request of the repository. */
export interface PullRequest {
  number: number;
  title: string;
  branch: string;
  fork: boolean;
}

/**
 * A worktree of the repository. `owner` tells who owns it: `tern` for a managed worktree (a linked worktree at `<root>/<repo>/<slug>` or a
 * managed checkout), `omp` for an omp-owned worktree (elsewhere in the omp worktree root), and null for a worktree that is not in the worktree
 * root. `managed` is true for a managed worktree. `main` is true for the main checkout. `kind` is null for the main checkout, `linked` for each
 * other git worktree and `checkout` for a managed checkout.
 */
export interface BranchWorktree {
  branch: string | null;
  path: string;
  main: boolean;
  managed: boolean;
  owner: WorktreeOwner;
  kind: WorktreeKind | null;
}

/** A branch name and the commit time of its tip in seconds. */
interface DatedBranch {
  date: number;
  name: string;
}

/** The branch picker data of a repository. `prsFailed` is true when `gh pr list` failed, and false offline and when `origin` is not a GitHub repository. */
export interface BranchesResult {
  repo: string;
  name: string;
  default: string;
  branches: string[];
  prs: PullRequest[];
  prsFailed: boolean;
  worktrees: BranchWorktree[];
  warnings: string[];
}

/** The open pull requests. `failed` is true when `gh pr list` failed. */
interface OpenPullRequests {
  failed: boolean;
  prs: PullRequest[];
}

const REMOTE_PREFIX = "refs/remotes/origin/";
const LOCAL_PREFIX = "refs/heads/";

/**
 * Each local branch and each branch on `origin`, with the date of its tip. A name with a local and an `origin` ref comes twice.
 *
 * @param root - The root folder of the repository.
 * @param originPresent - True when the repository has an `origin` remote, so that the list also holds the branches on `origin`.
 * @returns The name of each local branch and each `origin` branch, with the commit time of its tip.
 */
const listBranches = async (
  root: string,
  originPresent: boolean
): Promise<DatedBranch[]> => {
  const patterns = originPresent
    ? ["refs/remotes/origin", "refs/heads"]
    : ["refs/heads"];

  const output = await gitMust(
    root,
    "for-each-ref",
    "--format=%(committerdate:unix) %(refname)",
    ...patterns
  );

  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const space = line.indexOf(" ");
      const ref = line.slice(space + 1);

      return {
        date: Number(line.slice(0, space)),
        name: ref.startsWith(REMOTE_PREFIX)
          ? ref.slice(REMOTE_PREFIX.length)
          : ref.slice(LOCAL_PREFIX.length),
      };
    })
    .filter((branch) => branch.name !== "HEAD");
};

/**
 * The names of `dated` and the branch of each head that is not in `dated`, each once at its newest date, newest first. On an equal date, `dated` comes first in its order.
 *
 * @param dated - The branches of the repository, with the date of each tip.
 * @param heads - The HEAD of each managed checkout.
 * @returns The branch names, each once, newest first.
 */
const mergeBranches = (
  dated: DatedBranch[],
  heads: CheckoutHead[]
): string[] => {
  const known = new Set(dated.map((branch) => branch.name));

  const extra = heads.flatMap((head) =>
    head.branch === null || known.has(head.branch)
      ? []
      : [{ date: head.date, name: head.branch }]
  );

  return [
    ...new Set(
      [...dated, ...extra]
        .toSorted((left, right) => right.date - left.date)
        .map((branch) => branch.name)
    ),
  ];
};

/**
 * The git worktrees of the repository at `root`, then a managed checkout entry for each head of `heads`.
 *
 * @param wtRoot - The worktree root that tells who owns each worktree.
 * @param root - The root folder of the repository.
 * @param repoWorktrees - The git worktrees of the repository.
 * @param heads - The HEAD of each managed checkout.
 * @returns The git worktrees, then an entry for each managed checkout.
 */
const listedWorktrees = (
  wtRoot: WorktreeRoot,
  root: string,
  repoWorktrees: Worktree[],
  heads: CheckoutHead[]
): BranchWorktree[] => [
  ...repoWorktrees.map(({ branch, main, path: dir }) => {
    const owner = worktreeOwner(wtRoot, root, dir);
    const kind = main ? null : ("linked" as const);
    const managed = owner === "tern";

    return { branch, kind, main, managed, owner, path: dir };
  }),
  ...heads.map((head) => ({
    branch: head.branch,
    kind: "checkout" as const,
    main: false,
    managed: true,
    owner: "tern" as const,
    path: head.path,
  })),
];

const openPullRequests = async (
  repoRef: GithubRepoRef,
  warnings: string[]
): Promise<OpenPullRequests> => {
  const { error, prs } = await listPullRequests(
    repoRef,
    ["--state", "open", "--limit", "200"],
    ["number", "title", "headRefName", "isCrossRepository"]
  );

  if (error !== null) {
    warnings.push(`pr list failed: ${error}`);
  }

  return {
    failed: error !== null,
    prs: prs.map((pr) => ({
      branch: pr.headRefName,
      fork: pr.isCrossRepository,
      number: pr.number,
      title: pr.title,
    })),
  };
};

/**
 * `branches --repo <dir> [--offline]`: the branches, open pull requests and worktrees of the repository that holds `dir`. `--offline` reads only local refs: no fetch and no pull requests.
 * A `dir` in an ovnfs checkout stands for the folder that the checkout was opened on. The managed checkouts come after the git worktrees, sorted by path,
 * and the branch of each one that the main checkout and `origin` do not have is in `branches` at the date of its HEAD. No fetch runs in a checkout.
 *
 * @param args - The command line arguments that come after `branches`.
 * @returns The branches, open pull requests, worktrees and warnings of the repository.
 */
export const run = async (args: string[]): Promise<BranchesResult> => {
  const { values } = parseArgs({
    args,
    options: {
      offline: { default: false, type: "boolean" },
      repo: { type: "string" },
    },
  });

  if (values.repo === undefined) {
    throw new CliError("bad_args", "branches needs --repo <dir>");
  }

  const all = await knownCheckouts(loadConfig());
  const root = await requireRepoRoot(sourceDirOf(all, values.repo));
  const { offline } = values;
  const warningLines: string[] = [];
  const origin = await readOrigin(root);

  if (origin.present && !offline) {
    const fetchWarning = await fetchOrigin(root, true);

    if (fetchWarning !== null) {
      warningLines.push(fetchWarning);
    }
  }

  const repoRef = offline ? null : origin.github;

  const managed = managedCheckouts(all, root).toSorted((left, right) =>
    left.path.localeCompare(right.path, "en")
  );

  const [dated, pullRequests, repoWorktrees, defaultName, wtRoot, heads] =
    await Promise.all([
      listBranches(root, origin.present),
      repoRef === null
        ? { failed: false, prs: [] }
        : openPullRequests(repoRef, warningLines),
      worktrees(root),
      defaultBranch(root, repoRef),
      worktreeRoot(),
      checkoutHeads(managed),
    ]);

  return {
    branches: mergeBranches(dated, heads),
    default: defaultName,
    name: path.basename(root),
    prs: pullRequests.prs,
    prsFailed: pullRequests.failed,
    repo: root,
    warnings: warningLines,
    worktrees: listedWorktrees(wtRoot, root, repoWorktrees, heads),
  };
};
