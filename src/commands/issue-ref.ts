import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { CliError } from "../proc.ts";
import { parseIssueRef, repoKey } from "../repo-ref.ts";

/**
 * `issue-ref -- <text>` or `issue-ref --stdin`: reads one issue or pull request reference, with no git and no network. With `--stdin`, the text
 * comes on standard input, so no process list shows it. `repo` is the name with owner in lowercase, or null for a bare number.
 */
export const run = (args: string[]) => {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { stdin: { type: "boolean" } },
  });

  const fromStdin = values.stdin === true;

  if (positionals.length !== (fromStdin ? 0 : 1)) {
    throw new CliError("bad_args", "issue-ref needs one issue reference");
  }

  const ref = parseIssueRef(
    fromStdin ? readFileSync(0, "utf-8").trim() : positionals[0]
  );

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
