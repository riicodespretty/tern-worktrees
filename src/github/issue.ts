import type { Config } from "@/config/config.ts";
import { badArgs, CliError } from "@/core/proc/proc.ts";
import {
  nameWithOwner,
  parseIssueRef,
  repoKey,
} from "@/core/repo-ref/repo-ref.ts";
import type { GithubRepoRef } from "@/core/repo-ref/repo-ref.ts";
import { git, requireBranchName } from "@/git/git.ts";
import { requireRepoRoot } from "@/git/layout/layout.ts";
import { clonePath, gh, readOrigin } from "@/github/github.ts";
import { checkoutsByBranch, sourceDirOf } from "@/ovnfs/ovnfs.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

/** The issue that `create --issue` gives in its result: its number, URL and title. */
export interface CreatedIssue {
  number: number;
  url: string;
  title: string;
}

/** The fields of `gh issue view --json` that set the branch name and the warning of an issue. */
interface IssueView {
  number: number;
  title: string;
  labels: { name: string }[];
  issueType: { name: string } | null;
  state: string;
}

/** An issue or pull request reference resolved to the main checkout `root` of its repository `repo`. */
interface IssueInput {
  root: string;
  repo: GithubRepoRef;
  number: string;
  kind: "issue" | "pr";
}

/** What `create --issue --suggest` prints: the branch that `create --issue` makes or reuses. */
export interface SuggestedIssue {
  branch: string;
  issue: CreatedIssue;
  repo: string;
  warnings: string[];
}

/** The issue that `create` makes or reuses a branch for. `override` is the branch name of `--branch`. */
export interface IssueSource {
  issue: {
    created: CreatedIssue;
    input: IssueInput;
    override: string | undefined;
    view: IssueView;
  };
}

/** The flags of `create` that {@link issueStart} reads. */
export interface IssueOptions {
  branch?: string;
  issue?: string;
  new: boolean;
  pr?: string;
  repo?: string;
  suggest: boolean;
}

/** What `create` does for `--issue`: print `suggestion`, or make or reuse the worktree of `checked` with `warnings`. */
export type IssueStart =
  | { suggestion: SuggestedIssue }
  | {
      checked: { repo: string; source: IssueSource | { pr: string } };
      warnings: string[];
    };

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "for",
  "in",
  "of",
  "on",
  "the",
  "to",
]);

/**
 * The branch name of an issue: `fix/<number>-<words>` when the issue type is `Bug` or a label is in `fixLabels`, else `feat/<number>-<words>`.
 * It uses the words of the title in lowercase and without accents, and drops a leading `[tag]`, issue numbers and English stop words.
 * It keeps at most five words and 40 characters.
 *
 * @param number - The number of the issue.
 * @param title - The title of the issue.
 * @param issueType - The issue type of the issue, or null when the issue has no type.
 * @param labels - The labels of the issue.
 * @param fixLabels - The label names that give the `fix` prefix.
 * @returns The branch name of the issue.
 */
export const issueBranchName = (
  number: number,
  title: string,
  issueType: { name: string } | null,
  labels: { name: string }[],
  fixLabels: string[]
) => {
  const prefix =
    issueType?.name === "Bug" ||
    labels.some((label) =>
      fixLabels.some(
        (fixLabel) => fixLabel.toLowerCase() === label.name.toLowerCase()
      )
    )
      ? "fix"
      : "feat";

  const words = title
    .replace(/^\s*\[[^\]]*\]/u, "")
    .replaceAll(/\(#[0-9]+\)|#[0-9]+/gu, "")
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/['"‘’‚‛“”„‟«»‹›]/gu, "")
    .split(/[^a-z0-9]/u)
    .filter((word) => word !== "" && !STOP_WORDS.has(word))
    .slice(0, 5);

  let slug = "";

  for (const word of words) {
    const candidate = slug === "" ? word : `${slug}-${word}`;

    if (candidate.length > 40) {
      break;
    }

    slug = candidate;
  }

  const suffix = slug === "" ? "" : `-${slug}`;

  return `${prefix}/${number}${suffix}`;
};

const resolveIssue = async (
  text: string,
  dir: string | undefined,
  checkouts: readonly OvnfsCheckout[],
  cloneRoot: string
) => {
  const ref = parseIssueRef(text);

  if (ref === null) {
    throw badArgs(`bad issue reference ${text}`);
  }

  if (ref.repo === null && dir === undefined) {
    throw badArgs("an issue number needs --repo");
  }

  let { repo } = ref;

  if (dir !== undefined) {
    const root = await requireRepoRoot(sourceDirOf(checkouts, dir));
    const { github: origin } = await readOrigin(root);

    if (origin !== null) {
      repo ??= origin;

      if (repoKey(origin) === repoKey(repo)) {
        return { ...ref, repo, root };
      }
    }
  }

  if (repo === null) {
    throw badArgs("--issue needs a GitHub origin");
  }

  const found = await clonePath(repo, cloneRoot);

  if (found.state !== "clone") {
    throw new CliError(
      "not_cloned",
      `${nameWithOwner(repo)} is not cloned at ${found.root}`,
      { path: found.root, repo: nameWithOwner(repo) }
    );
  }

  return { ...ref, repo, root: found.root };
};

const readIssue = async (input: IssueInput) => {
  const json = await gh.must([
    "issue",
    "view",
    input.number,
    "--repo",
    nameWithOwner(input.repo),
    "--json",
    "number,title,labels,issueType,state",
  ]);

  // SAFETY: `gh issue view --json` prints the fields that its `--json` flag names.
  const view = JSON.parse(json) as IssueView;

  return {
    created: {
      number: view.number,
      title: view.title,
      url: `https://github.com/${nameWithOwner(input.repo)}/issues/${input.number}`,
    },
    view,
  };
};

const issueBranches = async (
  root: string,
  checkouts: readonly OvnfsCheckout[]
) => {
  const output = await git.must([
    "-C",
    root,
    "for-each-ref",
    "--format=%(refname)",
    "refs/heads",
    "refs/remotes/origin",
  ]);

  const refs = output
    .split("\n")
    .map(
      (ref) =>
        [ref.replace(/refs\/(?:heads\/|remotes\/origin\/)/u, ""), root] as const
    );

  const held = [...(await checkoutsByBranch(checkouts, root))].map(
    ([branch, checkout]) => [branch, checkout.path] as const
  );

  return new Map([...refs, ...held]);
};

const namesIssue = (ternIssue: string, input: IssueInput) => {
  const linked = parseIssueRef(ternIssue.trim());

  if (linked === null || linked.kind !== "issue" || linked.repo === null) {
    return false;
  }

  return (
    linked.number === input.number &&
    repoKey(linked.repo) === repoKey(input.repo)
  );
};

const ternIssueOf = async (dir: string, branch: string) => {
  const result = await git.run([
    "-C",
    dir,
    "config",
    "--get",
    `branch.${branch}.ternIssue`,
  ]);

  if (result.status === 1) {
    return null;
  }

  if (result.status !== 0) {
    throw new CliError("git_failed", result.stderr.trim());
  }

  return result.stdout;
};

const relatedBranch = async (
  input: IssueInput,
  folders: Map<string, string>
) => {
  const related = [...folders].filter(([branch]) =>
    ["fix", "feat"].some(
      (prefix) =>
        branch === `${prefix}/${input.number}` ||
        branch.startsWith(`${prefix}/${input.number}-`)
    )
  );

  const links = await Promise.all(
    related.map(async ([branch, dir]) => ({
      branch,
      ternIssue: await ternIssueOf(dir, branch),
    }))
  );

  const existing =
    links.find(
      ({ ternIssue }) => ternIssue !== null && namesIssue(ternIssue, input)
    ) ?? links.find(({ ternIssue }) => ternIssue === null);

  return existing?.branch ?? null;
};

/**
 * The branch of the issue of `source`: the `--branch` name, else a related branch to reuse, else a new {@link issueBranchName}. A new name
 * gets `-2`, `-3` and so on while a branch has that name. `checkouts` is the list of `ovnfs ls`, so a branch that only a managed checkout
 * holds also counts. `create` checks the branch name, and `--suggest` checks it in {@link issueStart}.
 *
 * The branch names are the local and `origin` branches of the main checkout, then the branch of each managed checkout, as
 * {@link checkoutsByBranch} gives it, each with the folder that holds its git settings. A related branch is `fix/<n>` or `feat/<n>` of the
 * issue. A related branch with a git setting `branch.<branch>.ternIssue` that names the issue comes first, then a related branch with no such
 * setting.
 *
 * @param source - The issue that `create` makes or reuses a branch for.
 * @param checkouts - The list of managed checkouts of `ovnfs ls`.
 * @param config - The settings of the options file.
 * @returns The branch name and a flag that is true when the branch is new.
 */
export const chooseIssueBranch = async (
  source: IssueSource,
  checkouts: readonly OvnfsCheckout[],
  config: Config
) => {
  const { input, override, view } = source.issue;
  const folders = await issueBranches(input.root, checkouts);

  if (override !== undefined) {
    return { branch: override, isNew: !folders.has(override) };
  }

  const reused = await relatedBranch(input, folders);

  if (reused !== null) {
    return { branch: reused, isNew: false };
  }

  const base = issueBranchName(
    view.number,
    view.title,
    view.issueType,
    view.labels,
    config.issueBranch.fixLabels
  );

  const suffixed = Array.from(
    { length: folders.size },
    (_, index) => `${base}-${index + 2}`
  );

  let branch = base;

  for (const next of suffixed) {
    if (!folders.has(branch)) {
      break;
    }

    branch = next;
  }

  return { branch, isNew: true };
};

/**
 * Writes the issue URL to `branch.<branch>.ternIssue` in the git config that `dir` uses, and gives `{ issue }` for the result of `create`. Writes nothing on GitHub.
 *
 * @param source - The issue of the branch.
 * @param dir - The folder with the git config that gets the setting.
 * @param branch - The name of the branch that gets the issue URL.
 * @returns The issue for the result of `create`.
 */
export const recordIssue = async (
  source: IssueSource,
  dir: string,
  branch: string
) => {
  const { created } = source.issue;
  await git.must([
    "-C",
    dir,
    "config",
    `branch.${branch}.ternIssue`,
    created.url,
  ]);

  return { issue: created };
};

/**
 * What `create` does for `options`, with the settings of the options file `config`: null without `--issue`. A pull request URL gives the `--pr`
 * source. `--suggest` gives the suggestion and changes nothing. `loadCheckouts` gives the list of `ovnfs ls`, and `issueStart` calls it only after
 * the flag checks. Throws `bad_args` on a combination of flags that is not valid or on a bad branch name for `--suggest`, and `not_cloned` when
 * the repository of the issue has no clone. The repository of the issue resolves to the main checkout of `--repo` when its `origin` names that
 * repository, else to the clone in the clone root. It does not clone.
 *
 * @param options - The flags of `create`.
 * @param config - The settings of the options file.
 * @param loadCheckouts - The function that gives the list of `ovnfs ls`.
 * @returns The suggestion, or the source of `create` after its checks, or null without `--issue`.
 */
export const issueStart = async (
  options: IssueOptions,
  config: Config,
  loadCheckouts: () => Promise<readonly OvnfsCheckout[]>
) => {
  if (options.issue === undefined) {
    if (options.suggest) {
      throw badArgs("--suggest needs --issue");
    }

    return null;
  }

  if (options.pr !== undefined || options.new) {
    throw badArgs("--issue does not combine with --pr or --new");
  }

  const checkouts = await loadCheckouts();

  const input = await resolveIssue(
    options.issue,
    options.repo,
    checkouts,
    config.cloneRoot
  );

  if (input.kind === "pr") {
    if (options.branch !== undefined || options.suggest) {
      throw badArgs(
        "--branch and --suggest do not apply to a pull request URL"
      );
    }

    const pullRequest: IssueStart = {
      checked: { repo: input.root, source: { pr: input.number } },
      warnings: [],
    };

    return pullRequest;
  }

  const { created: issue, view } = await readIssue(input);
  const repo = input.root;

  const warnings =
    view.state === "CLOSED" ? [`issue closed: ${issue.url}`] : [];

  const source: IssueSource = {
    issue: { input, view, created: issue, override: options.branch },
  };

  if (options.suggest) {
    const { branch } = await chooseIssueBranch(source, checkouts, config);
    await requireBranchName(repo, branch);

    const suggested: IssueStart = {
      suggestion: { branch, issue, repo, warnings },
    };

    return suggested;
  }

  const checked: IssueStart = { checked: { repo, source }, warnings };

  return checked;
};
