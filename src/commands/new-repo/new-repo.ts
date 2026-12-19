import { parseArgs } from "node:util";

import { CliError } from "@/core/proc/proc.ts";
import { nameWithOwner } from "@/core/repo-ref/repo-ref.ts";
import {
  cloneDestination,
  cloneRepo,
  ghMust,
  parseNameWithOwner,
} from "@/github/github.ts";

/** The clone of a new GitHub repository. */
export interface NewRepoResult {
  root: string;
  nameWithOwner: string;
}

/**
 * `new-repo <owner/name> --visibility private|public`: checks that the clone path is free, creates the GitHub repository with a README, then clones it into the clone root.
 *
 * @param args - The arguments of the command, with the `owner/name` of the repository and the `--visibility` flag.
 * @returns The root folder of the clone and the `owner/name` of the new repository.
 */
export const run = async (args: string[]) => {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { visibility: { type: "string" } },
  });

  const repoRef = parseNameWithOwner("new-repo", positionals);
  const { visibility } = values;

  if (visibility !== "private" && visibility !== "public") {
    throw new CliError(
      "bad_args",
      "new-repo needs --visibility private or public"
    );
  }

  await cloneDestination(repoRef);
  await ghMust(
    "repo",
    "create",
    nameWithOwner(repoRef),
    `--${visibility}`,
    "--add-readme"
  );
  const { root } = await cloneRepo(repoRef);

  return {
    nameWithOwner: nameWithOwner(repoRef),
    root,
  } satisfies NewRepoResult;
};
