import { parseArgs } from "node:util";

import { loadConfig } from "@/config/config.ts";
import { parseRepoRef } from "@/core/repo-ref/repo-ref.ts";
import { errorOf, lines } from "@/git/git.ts";
import { clonePath, gh } from "@/github/github.ts";

/** A GitHub repository. `local` is its clone in the clone root, or null when the clone path has no clone of this repository. */
export interface GithubRepo {
  nameWithOwner: string;
  isPrivate: boolean;
  description: string;
  local: string | null;
}

/** The GitHub repositories of the user and of each organization of the user. */
export interface ReposResult {
  owners: string[];
  repos: GithubRepo[];
  warnings: string[];
}

type GhRepo = Omit<GithubRepo, "local">;

const localClone = async (cloneRoot: string, text: string) => {
  const repoRef = parseRepoRef(text);
  const found = repoRef === null ? null : await clonePath(repoRef, cloneRoot);

  return found?.state === "clone" ? found.root : null;
};

/**
 * `repos`: the GitHub repositories of the user and of each organization of the user, with the local clone of each. When the repository list
 * of an organization fails, the result does not include that organization and has a warning.
 */
export const run = async (args: string[]) => {
  parseArgs({ args, options: {} });
  const { cloneRoot } = loadConfig();
  const login = await gh.must(["api", "user", "--jq", ".login"]);
  const orgs = await gh.run(["org", "list"]);
  const orgError = errorOf(orgs);
  const warnings = orgError === null ? [] : [`org list failed: ${orgError}`];

  const owners = [
    login.trim(),
    ...(orgError === null ? lines(orgs.stdout) : []),
  ];

  const fields = "nameWithOwner,isPrivate,description";

  const lists = await Promise.all(
    owners.map(async (owner) => {
      const result = await gh.run([
        "repo",
        "list",
        owner,
        "--limit",
        "200",
        "--json",
        fields,
      ]);

      const error = errorOf(result);

      if (error !== null) {
        warnings.push(`repo list ${owner} failed: ${error}`);

        return null;
      }

      // SAFETY: `gh repo list --json` prints an array with the fields it names.
      return { owner, repos: JSON.parse(result.stdout) as GhRepo[] };
    })
  );

  const listed = lists.filter((entry) => entry !== null);

  const repos = await Promise.all(
    listed
      .flatMap((entry) => entry.repos)
      .map(async (repo) => ({
        ...repo,
        local: await localClone(cloneRoot, repo.nameWithOwner),
      }))
  );

  return {
    owners: listed.map((entry) => entry.owner),
    repos,
    warnings,
  } satisfies ReposResult;
};
