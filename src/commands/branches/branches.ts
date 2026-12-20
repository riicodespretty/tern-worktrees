import path from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { worktreeOwner, worktreeRoot } from "@/config/paths/paths.ts";
import type {
  WorktreeKind,
  WorktreeOwner,
  WorktreeRoot,
} from "@/config/paths/paths.ts";
import { CliError } from "@/core/proc/proc.ts";
import type { GithubRepoRef } from "@/core/repo-ref/repo-ref.ts";
import { fetchOrigin, gitAt, lines } from "@/git/git.ts";
import { requireRepoRoot } from "@/git/layout/layout.ts";
import { worktrees } from "@/git/worktrees/worktrees.ts";
import type { Worktree } from "@/git/worktrees/worktrees.ts";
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

interface OpenPullRequests {
  failed: boolean;
  prs: PullRequest[];
}

const REMOTE_PREFIX = "refs/remotes/origin/";
const LOCAL_PREFIX = "refs/heads/";

/** Reads `git for-each-ref --format='%(committerdate:unix) %(refname)'` lines as branch names with dates, without `origin/HEAD`. */
export const parseDatedRefs = (output: string) =>
  lines(output)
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

const listBranches = async (root: string, originPresent: boolean) => {
  const patterns = originPresent
    ? ["refs/remotes/origin", "refs/heads"]
    : ["refs/heads"];

  const output = await gitAt(root).must([
    "for-each-ref",
    "--format=%(committerdate:unix) %(refname)",
    ...patterns,
  ]);

  return parseDatedRefs(output);
};

const mergeBranches = (dated: DatedBranch[], heads: CheckoutHead[]) => {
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

const listedWorktrees = (
  wtRoot: WorktreeRoot,
  root: string,
  repoWorktrees: Worktree[],
  heads: CheckoutHead[]
) => [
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

const openPullRequests = async (repoRef: GithubRepoRef, warnings: string[]) => {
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
  } satisfies OpenPullRequests;
};

/**
 * `branches --repo <dir> [--offline]`: the branches, open pull requests and worktrees of the repository that holds `dir`. `--offline` reads only local refs: no fetch and no pull requests.
 * A `dir` in an ovnfs checkout stands for the folder that the checkout was opened on. The managed checkouts come after the git worktrees, sorted by path,
 * and the branch of each one that the main checkout and `origin` do not have is in `branches` at the date of its HEAD. No fetch runs in a checkout.
 *
 * @param args - The command line arguments that come after `branches`.
 * @returns The branches, open pull requests, worktrees and warnings of the repository.
 */
export const run = async (args: string[]) => {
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
  const dir = sourceDirOf(all, values.repo);

  const [root, origin] = await Promise.all([
    requireRepoRoot(dir),
    readOrigin(dir),
  ]);

  const { offline } = values;
  const warningLines: string[] = [];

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

  const [dated, pullRequests, [wtRoot, repoWorktrees], defaultName, heads] =
    await Promise.all([
      listBranches(root, origin.present),
      repoRef === null
        ? { failed: false, prs: [] }
        : openPullRequests(repoRef, warningLines),
      worktreeRoot().then(
        async (found) => [found, await worktrees(root, found.dir)] as const
      ),
      defaultBranch(root, repoRef),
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
  } satisfies BranchesResult;
};
