import { loadConfig } from './config.ts';
import { gitMust, gitRun, gitSucceeds, requireRepoRoot } from './git.ts';
import { clonePath, ghMust, readOrigin } from './github.ts';
import { checkoutHeads, checkoutName, managedCheckouts, sourceDirOf } from './ovnfs.ts';
import type { OvnfsCheckout } from './ovnfs.ts';
import { CliError } from './proc.ts';
import { nameWithOwner, parseIssueRef, repoKey } from './repo-ref.ts';
import type { GithubRepoRef } from './repo-ref.ts';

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
  kind: 'issue' | 'pr';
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
  issue: { created: CreatedIssue; input: IssueInput; override: string | undefined; view: IssueView };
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
export type IssueStart = { suggestion: SuggestedIssue } | { checked: { repo: string; source: IssueSource | { pr: string } }; warnings: string[] };

const STOP_WORDS = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'the', 'to']);

const badArgs = (message: string): CliError => new CliError('bad_args', message);

/**
 * The branch name of an issue: `fix/<number>-<words>` when the issue type is `Bug` or a label is in `fixLabels`, else `feat/<number>-<words>`.
 * The words come from the title in lowercase and without accents, without a leading `[tag]`, issue numbers and English stop words: at most five words and 40 characters.
 */
export const issueBranchName = (number: number, title: string, issueType: { name: string } | null, labels: { name: string }[], fixLabels: string[]): string => {
  const prefix = issueType?.name === 'Bug' || labels.some(label => fixLabels.some(fixLabel => fixLabel.toLowerCase() === label.name.toLowerCase())) ? 'fix' : 'feat';
  const words = title
    .replace(/^\s*\[[^\]]*\]/u, '')
    .replaceAll(/\(#[0-9]+\)|#[0-9]+/gu, '')
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll(/['"‘’‚‛“”„‟«»‹›]/gu, '')
    .split(/[^a-z0-9]/u)
    .filter(word => word !== '' && !STOP_WORDS.has(word))
    .slice(0, 5);
  let slug = '';
  for (const word of words) {
    const candidate = slug === '' ? word : `${slug}-${word}`;
    if (candidate.length > 40) {
      break;
    }
    slug = candidate;
  }
  const suffix = slug === '' ? '' : `-${slug}`;
  return `${prefix}/${number}${suffix}`;
};

/** Resolves an issue reference to the main checkout of its repository: the one of `dir` when its `origin` matches, else the clone in the clone root. Does not clone. */
const resolveIssue = async (text: string, dir: string | undefined, checkouts: readonly OvnfsCheckout[]): Promise<IssueInput> => {
  const ref = parseIssueRef(text);
  if (ref === null) {
    throw badArgs(`bad issue reference ${text}`);
  }
  if (ref.repo === null && dir === undefined) {
    throw badArgs('an issue number needs --repo');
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
    throw badArgs('--issue needs a GitHub origin');
  }
  const found = await clonePath(repo, loadConfig().cloneRoot);
  if (found.state !== 'clone') {
    throw new CliError('not_cloned', `${nameWithOwner(repo)} is not cloned at ${found.root}`, { path: found.root, repo: nameWithOwner(repo) });
  }
  return { ...ref, repo, root: found.root };
};

const readIssue = async (input: IssueInput): Promise<{ created: CreatedIssue; view: IssueView }> => {
  const json = await ghMust('issue', 'view', input.number, '--repo', nameWithOwner(input.repo), '--json', 'number,title,labels,issueType,state');
  // SAFETY: `gh issue view --json` prints the fields that its `--json` flag names.
  const view = JSON.parse(json) as IssueView;
  return { created: { number: view.number, title: view.title, url: `https://github.com/${nameWithOwner(input.repo)}/issues/${input.number}` }, view };
};

const checkBranchName = async (root: string, branch: string): Promise<void> => {
  if (!(await gitSucceeds(root, 'check-ref-format', '--branch', branch))) {
    throw badArgs(`bad branch name ${branch}`);
  }
};

/**
 * Each branch name of the repository, with the folder that holds its git settings: the local and `origin` branches of the main checkout `root`,
 * then the branch of each managed checkout with the {@link checkoutName} of that branch as its name.
 */
const issueBranches = async (root: string, checkouts: readonly OvnfsCheckout[]): Promise<Map<string, string>> => {
  const output = await gitMust(root, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin');
  const refs = output.split('\n').map(ref => [ref.replace(/refs\/(?:heads\/|remotes\/origin\/)/u, ''), root] as const);
  const managed = managedCheckouts(checkouts, root);
  const heads = await checkoutHeads(managed);
  const held = heads.flatMap(({ branch, path }, index) => (branch !== null && managed[index].name === checkoutName(root, branch) ? [[branch, path] as const] : []));
  return new Map([...refs, ...held]);
};

/** Tells if `ternIssue`, the text of the git setting `branch.<branch>.ternIssue`, names the issue of `input`. */
const namesIssue = (ternIssue: string, input: IssueInput): boolean => {
  const linked = parseIssueRef(ternIssue.trim());
  if (linked === null || linked.kind !== 'issue' || linked.repo === null) {
    return false;
  }
  return linked.number === input.number && repoKey(linked.repo) === repoKey(input.repo);
};

/** The branch `fix/<n>` or `feat/<n>` of the issue to reuse: one with a `ternIssue` that names the issue, else one with no `ternIssue`. Null when there is none. */
const relatedBranch = async (input: IssueInput, folders: Map<string, string>): Promise<string | null> => {
  const related = [...folders].filter(([branch]) => ['fix', 'feat'].some(prefix => branch === `${prefix}/${input.number}` || branch.startsWith(`${prefix}/${input.number}-`)));
  const links = await Promise.all(related.map(async ([branch, dir]) => ({ branch, result: await gitRun(dir, 'config', '--get', `branch.${branch}.ternIssue`) })));
  const existing = links.find(({ result }) => namesIssue(result.stdout, input)) ?? links.find(({ result }) => result.status !== 0);
  return existing?.branch ?? null;
};

/**
 * The branch of the issue of `source`: the `--branch` name, else a related branch to reuse, else a new {@link issueBranchName}, with `-2`, `-3` and so on
 * when a branch has the name. `checkouts` is the list of `ovnfs ls`, so a branch that only a managed checkout holds counts.
 */
export const chooseIssueBranch = async (source: IssueSource, checkouts: readonly OvnfsCheckout[]): Promise<{ branch: string; isNew: boolean }> => {
  const { input, override, view } = source.issue;
  const folders = await issueBranches(input.root, checkouts);
  if (override !== undefined) {
    await checkBranchName(input.root, override);
    return { branch: override, isNew: !folders.has(override) };
  }
  const reused = await relatedBranch(input, folders);
  if (reused !== null) {
    return { branch: reused, isNew: false };
  }
  const base = issueBranchName(view.number, view.title, view.issueType, view.labels, loadConfig().issueBranch.fixLabels);
  let branch = base;
  let suffix = 2;
  while (folders.has(branch)) {
    branch = `${base}-${suffix}`;
    suffix += 1;
  }
  await checkBranchName(input.root, branch);
  return { branch, isNew: true };
};

/** Writes the issue URL to `branch.<branch>.ternIssue` in the git config that `dir` uses, and gives `{ issue }` for the result of `create`. Writes nothing on GitHub. */
export const recordIssue = async (source: IssueSource, dir: string, branch: string): Promise<{ issue: CreatedIssue }> => {
  const { created } = source.issue;
  await gitMust(dir, 'config', `branch.${branch}.ternIssue`, created.url);
  return { issue: created };
};

/**
 * What `create` does for `options`: null without `--issue`. A pull request URL gives the `--pr` source. `--suggest` gives the suggestion and changes nothing.
 * `loadCheckouts` gives the list of `ovnfs ls`, and `issueStart` calls it only after the flag checks. Throws `bad_args` on flags that do not go together, and `not_cloned` when the repository of the issue has no clone.
 */
export const issueStart = async (options: IssueOptions, loadCheckouts: () => Promise<readonly OvnfsCheckout[]>): Promise<IssueStart | null> => {
  if (options.issue === undefined) {
    if (options.suggest) {
      throw badArgs('--suggest needs --issue');
    }
    return null;
  }
  if (options.pr !== undefined || options.new) {
    throw badArgs('--issue does not combine with --pr or --new');
  }
  const checkouts = await loadCheckouts();
  const input = await resolveIssue(options.issue, options.repo, checkouts);
  if (input.kind === 'pr') {
    if (options.branch !== undefined || options.suggest) {
      throw badArgs('--branch and --suggest do not apply to a pull request URL');
    }
    return { checked: { repo: input.root, source: { pr: input.number } }, warnings: [] };
  }
  const { created, view } = await readIssue(input);
  const warnings = view.state === 'CLOSED' ? [`issue closed: ${created.url}`] : [];
  const source: IssueSource = { issue: { created, input, override: options.branch, view } };
  if (options.suggest) {
    const { branch } = await chooseIssueBranch(source, checkouts);
    return { suggestion: { branch, issue: created, repo: input.root, warnings } };
  }
  return { checked: { repo: input.root, source }, warnings };
};
