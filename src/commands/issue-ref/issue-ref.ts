import { parseArgs } from "node:util";

import { CliError } from "@/core/proc/proc.ts";
import { parseIssueRef, repoKey } from "@/core/repo-ref/repo-ref.ts";

/** `issue-ref -- <text>` or `issue-ref --stdin`: parses one issue or pull request reference, or returns a null `ref`. With `--stdin`, the text does not appear in a process list. */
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
