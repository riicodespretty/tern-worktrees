import { parseArgs } from "node:util";

import { CliError } from "@/core/proc/proc.ts";
import { parseIssueRef, repoKey } from "@/core/repo-ref/repo-ref.ts";

/**
 * `issue-ref -- <text>` or `issue-ref --stdin`: reads one issue or pull request reference, with no git and no network. With `--stdin`, the text
 * comes on standard input, so no process list shows it. `repo` is the name with owner in lowercase, or null for a bare number.
 *
 * @param args - The command line arguments after `issue-ref`, with the reference text or the `--stdin` flag.
 * @param input - The function that reads standard input. Only `--stdin` calls it.
 * @returns An object with `ref` that holds the `kind`, the number and lowercase `repo` of the reference, or null when the text is not a reference.
 */
export const run = (args: string[], input: () => string) => {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { stdin: { type: "boolean" } },
  });

  const fromStdin = values.stdin === true;

  if (positionals.length !== (fromStdin ? 0 : 1)) {
    throw new CliError("bad_args", "issue-ref needs one issue reference");
  }

  const ref = parseIssueRef(fromStdin ? input().trim() : positionals[0]);

  return {
    ref:
      ref === null
        ? null
        : {
            kind: ref.kind,
            number: ref.number,
            repo: ref.repo === null ? null : repoKey(ref.repo),
          },
  };
};
