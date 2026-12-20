/** The GitHub owner and name of a repository. */
export interface GithubRepoRef {
  owner: string;
  name: string;
}

interface IssueRef {
  kind: "issue" | "pr";
  number: string;
  repo: GithubRepoRef | null;
}

const NAME_WITH_OWNER =
  /^(?<owner>[A-Za-z0-9][A-Za-z0-9._-]*)\/(?<name>(?!\.\.?$)[A-Za-z0-9._][A-Za-z0-9._-]*)$/u;

const GITHUB_URL =
  /^(?:git@github\.com:|https:\/\/github\.com\/)(?<owner>[^/]+)\/(?<name>[^/]+?)(?:\.git)?$/u;

const ISSUE_NUMBER = /^#?[1-9][0-9]*$/u;

const ISSUE_URL =
  /^https:\/\/github\.com\/(?<owner>[^/]+)\/(?<name>[^/]+)\/(?<kind>issues|pull)\/(?<number>[1-9][0-9]*)(?:[/?#].*)?$/u;

const refOf = (groups: Record<string, string> | undefined) =>
  groups ? { name: groups.name, owner: groups.owner } : null;

/** The `<owner>/<name>` form of `repoRef`, the name that `gh` uses for a repository. */
export const nameWithOwner = (repoRef: GithubRepoRef) =>
  `${repoRef.owner}/${repoRef.name}`;

/** The name with owner of `repoRef` in lowercase: two references with the same key name the same repository. */
export const repoKey = (repoRef: GithubRepoRef) =>
  nameWithOwner(repoRef).toLowerCase();

/** Reads a valid `<owner>/<name>` from `text`, else null. */
export const parseRepoRef = (text: string) =>
  refOf(NAME_WITH_OWNER.exec(text)?.groups);

/** Reads the owner and name of a `git@github.com:` or `https://github.com/` remote URL, with an optional `.git`, else null. */
export const parseGithubUrl = (url: string) =>
  refOf(GITHUB_URL.exec(url)?.groups);

/** Reads a GitHub issue or pull request URL, or a positive issue number with an optional `#` and no repository, else null. */
export const parseIssueRef = (text: string) => {
  if (ISSUE_NUMBER.test(text)) {
    return {
      kind: "issue",
      number: text.replace("#", ""),
      repo: null,
    } satisfies IssueRef;
  }

  const groups = ISSUE_URL.exec(text)?.groups;
  const repo = groups ? parseRepoRef(`${groups.owner}/${groups.name}`) : null;

  return groups && repo
    ? ({
        kind: groups.kind === "pull" ? "pr" : "issue",
        number: groups.number,
        repo,
      } satisfies IssueRef)
    : null;
};
