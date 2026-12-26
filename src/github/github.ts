import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { loadConfig } from "@/config/config.ts";
import { makeTernWtHome } from "@/config/paths/paths.ts";
import { CliError, tool } from "@/core/proc/proc.ts";
import {
  nameWithOwner,
  parseGithubUrl,
  parseRepoRef,
  repoKey,
} from "@/core/repo-ref/repo-ref.ts";
import type { GithubRepoRef } from "@/core/repo-ref/repo-ref.ts";
import { errorOf, gitAt } from "@/git/git.ts";
import { checkoutAt } from "@/git/layout/layout.ts";

/** Runs the GitHub CLI, whose failure is `gh_failed`. */
export const gh = tool("gh", "gh_failed");

/** A pull request as `gh pr list --json` and `gh pr view --json` print it. Each command asks for some of the fields. */
export interface GhPullRequest {
  number: number;
  title: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
}

/**
 * Lists the pull requests of `repoRef` that `filters` (`gh pr list` flags) select, with the `fields` of each. When gh fails, it returns no
 * pull requests and the gh error. Otherwise `error` is null.
 */
export const listPullRequests = async <Field extends keyof GhPullRequest>(
  repoRef: GithubRepoRef,
  filters: string[],
  fields: Field[]
) => {
  const result = await gh.run([
    "pr",
    "list",
    "--repo",
    nameWithOwner(repoRef),
    ...filters,
    "--json",
    fields.join(","),
  ]);

  const error = errorOf(result);

  // SAFETY: `gh pr list --json` prints an array of objects with the fields that its `--json` flag names.
  const prs =
    error === null
      ? (JSON.parse(result.stdout) as Pick<GhPullRequest, Field>[])
      : [];

  return { error, prs };
};

/**
 * The `origin` remote of a repository. `url` is its URL, and `github` is the GitHub owner and name in that URL, or null. Without a remote
 * URL, `url` is empty and `present` is false.
 */
export interface Origin {
  github: GithubRepoRef | null;
  present: boolean;
  url: string;
}

/** Reads the `origin` remote of the repository at `dir` with one `git remote get-url origin`. */
export const readOrigin = async (dir: string) => {
  const result = await gitAt(dir).run(["remote", "get-url", "origin"]);
  const url = result.stdout.trim();

  return {
    url,
    github: parseGithubUrl(url),
    present: url !== "",
  } satisfies Origin;
};

/**
 * The default branch: `origin/HEAD` when it is set. Otherwise the branch that GitHub reports for `repoRef`, or the current branch when
 * `repoRef` is null.
 */
export const defaultBranch = async (
  root: string,
  repoRef: GithubRepoRef | null
) => {
  const head = await gitAt(root).run([
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);

  if (head.status === 0) {
    return head.stdout.trim().slice("origin/".length);
  }

  const name =
    repoRef === null
      ? await gitAt(root).must(["branch", "--show-current"])
      : await gh.must([
          "repo",
          "view",
          nameWithOwner(repoRef),
          "--json",
          "defaultBranchRef",
          "--jq",
          ".defaultBranchRef.name",
        ]);

  return name.trim();
};

/**
 * Writes `base` to `branch.<branch>.gh-merge-base` in the git config that `dir` uses, so `gh pr create` there uses `base` as the base. A
 * failed write gives a warning and no error, because `create` made the worktree before the write.
 */
export const recordPullRequestBase = async (
  dir: string,
  branch: string,
  base: string
) => {
  const result = await gitAt(dir).run([
    "config",
    `branch.${branch}.gh-merge-base`,
    base,
  ]);

  return result.status === 0
    ? []
    : [`pull request base not set: ${result.stderr.trim()}`];
};

/** Reads the one `<owner/name>` positional of `command`, or throws `bad_args`. */
export const parseNameWithOwner = (command: string, positionals: string[]) => {
  const repoRef =
    positionals.length === 1 ? parseRepoRef(positionals[0]) : null;

  if (repoRef === null) {
    throw new CliError("bad_args", `${command} needs one <owner/name>`);
  }

  return repoRef;
};

/**
 * The clone path `<cloneRoot>/<owner>/<name>` of `repoRef` and its state: `clone` when the path holds a clone of it, `conflict` when it holds
 * something else, and null when nothing is at the path. The path is a clone when it is a main checkout with an `origin` that names the same
 * GitHub repository, by {@link repoKey}.
 */
export const clonePath = async (repoRef: GithubRepoRef, cloneRoot: string) => {
  const root = path.join(cloneRoot, repoRef.owner, repoRef.name);

  if (!existsSync(root)) {
    return { root, state: null };
  }

  const [checkout, origin] = await Promise.all([
    checkoutAt(root),
    readOrigin(root),
  ]);

  const isClone =
    checkout?.role === "main" &&
    origin.github !== null &&
    repoKey(origin.github) === repoKey(repoRef);

  return { root, state: isClone ? ("clone" as const) : ("conflict" as const) };
};

/** Like {@link clonePath} with the clone root of the options file, but throws `path_conflict` when the path holds something else. */
export const cloneDestination = async (repoRef: GithubRepoRef) => {
  const found = await clonePath(repoRef, loadConfig().cloneRoot);

  if (found.state === "conflict") {
    throw new CliError(
      "path_conflict",
      `${found.root} exists and is not a clone of ${nameWithOwner(repoRef)}`,
      { path: found.root }
    );
  }

  return { root: found.root, state: found.state };
};

/**
 * Clones `repoRef` to `<cloneRoot>/<owner>/<name>`, or reuses the clone there. Throws `path_conflict` when the path holds something else.
 * `cloned` is true when this call ran `gh repo clone`, false when it reused a clone.
 */
export const cloneRepo = async (repoRef: GithubRepoRef) => {
  const { root, state } = await cloneDestination(repoRef);

  if (state === "clone") {
    return { cloned: false, root };
  }

  makeTernWtHome(root);
  mkdirSync(path.dirname(root), { recursive: true });
  await gh.must(["repo", "clone", nameWithOwner(repoRef), root]);

  return { cloned: true, root };
};
