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

/** The path of a clone of a GitHub repository. `cloned` is true when this call ran `gh repo clone`, false when it reused a clone. */
export interface GithubClone {
  root: string;
  cloned: boolean;
}

/** The clone path of a GitHub repository: `clone` holds a clone of it, `conflict` holds something else, and null is nothing at the path. */
export interface ClonePath {
  root: string;
  state: "clone" | "conflict" | null;
}

/** A pull request as `gh pr list --json` and `gh pr view --json` print it. Each command asks for some of the fields. */
export interface GhPullRequest {
  number: number;
  title: string;
  headRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
}

/**
 * Lists the pull requests of `repoRef` that `filters` (`gh pr list` flags) select, with the `fields` of each. When gh fails, it gives no
 * pull requests and the gh error, else a null error.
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
 * The `origin` remote of a repository: `url` is its URL, empty without one, `present` is false without one, and `github` is the GitHub owner
 * and name of its URL, or null.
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
 * The default branch: `origin/HEAD`, else what GitHub reports for `repoRef`, else the current branch. When `repoRef` is null, it does not ask GitHub.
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
 * The clone path `<cloneRoot>/<owner>/<name>` of `repoRef` and its {@link ClonePath} state. The path is a clone when it is a main checkout
 * with an `origin` that names the same GitHub repository, by {@link repoKey}.
 */
export const clonePath = async (repoRef: GithubRepoRef, cloneRoot: string) => {
  const root = path.join(cloneRoot, repoRef.owner, repoRef.name);

  if (!existsSync(root)) {
    return { root, state: null } satisfies ClonePath;
  }

  const [checkout, origin] = await Promise.all([
    checkoutAt(root),
    readOrigin(root),
  ]);

  const isClone =
    checkout?.role === "main" &&
    origin.github !== null &&
    repoKey(origin.github) === repoKey(repoRef);

  const found: ClonePath = { root, state: isClone ? "clone" : "conflict" };

  return found;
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

/** Clones `repoRef` to `<cloneRoot>/<owner>/<name>`, or reuses the clone there. Throws `path_conflict` when the path holds something else. */
export const cloneRepo = async (repoRef: GithubRepoRef) => {
  const { root, state } = await cloneDestination(repoRef);

  if (state === "clone") {
    return { cloned: false, root } satisfies GithubClone;
  }

  makeTernWtHome(root);
  mkdirSync(path.dirname(root), { recursive: true });
  await gh.must(["repo", "clone", nameWithOwner(repoRef), root]);

  return { cloned: true, root } satisfies GithubClone;
};
