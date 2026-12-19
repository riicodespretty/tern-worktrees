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

/**
 * The `<owner>/<name>` form of `repoRef`, the name that `gh` uses for a repository.
 *
 * @param repoRef - The GitHub owner and name of the repository.
 * @returns The `<owner>/<name>` text of the repository.
 */
export const nameWithOwner = (repoRef: GithubRepoRef) =>
  `${repoRef.owner}/${repoRef.name}`;

/**
 * The key of `repoRef`: its name with owner in lowercase letters. Two repository references name the same GitHub repository when they have the same key.
 *
 * @param repoRef - The GitHub owner and name of the repository.
 * @returns The `<owner>/<name>` text of the repository in lowercase letters.
 */
export const repoKey = (repoRef: GithubRepoRef) =>
  nameWithOwner(repoRef).toLowerCase();

/**
 * Reads `<owner>/<name>` from `text`, or gives null when `text` is not a valid `<owner>/<name>`.
 *
 * @param text - The text to read as `<owner>/<name>`.
 * @returns The owner and name from `text`, or null when `text` is not a valid `<owner>/<name>`.
 */
export const parseRepoRef = (text: string) => {
  const groups = NAME_WITH_OWNER.exec(text)?.groups;

  return groups ? { name: groups.name, owner: groups.owner } : null;
};

/**
 * Reads the GitHub owner and name from the remote URL `url`, in the form `git@github.com:<owner>/<name>` or `https://github.com/<owner>/<name>`, with an optional `.git`. Gives null when `url` is not a GitHub URL.
 *
 * @param url - The remote URL of the repository.
 * @returns The owner and name from `url`, or null when `url` is not a GitHub URL.
 */
export const parseGithubUrl = (url: string) => {
  const groups = GITHUB_URL.exec(url)?.groups;

  return groups ? { name: groups.name, owner: groups.owner } : null;
};

/**
 * Reads a GitHub issue or pull request URL, or a positive issue number with an optional `#`. A bare number has no repository.
 *
 * @param text - The issue or pull request URL, or the issue number with an optional `#`.
 * @returns The repository, the number and the `kind` of the reference, or null when `text` is not a valid reference.
 */
export const parseIssueRef = (text: string) => {
  if (/^#?[1-9][0-9]*$/u.test(text)) {
    return {
      kind: "issue",
      number: text.replace("#", ""),
      repo: null,
    } satisfies IssueRef;
  }

  const groups =
    /^https:\/\/github\.com\/(?<owner>[^/]+)\/(?<name>[^/]+)\/(?<kind>issues|pull)\/(?<number>[1-9][0-9]*)(?:[/?#].*)?$/u.exec(
      text
    )?.groups;

  if (!groups) {
    return null;
  }

  const repo = parseRepoRef(`${groups.owner}/${groups.name}`);

  return repo
    ? ({
        kind: groups.kind === "pull" ? "pr" : "issue",
        number: groups.number,
        repo,
      } satisfies IssueRef)
    : null;
};
