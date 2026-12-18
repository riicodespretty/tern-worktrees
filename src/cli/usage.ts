interface CommandUsage {
  summary: string;
  usage: string[];
}

/** The summary and usage lines of each command, in the order of skills/tern-worktrees/SKILL.md. `tern-wt --help` lists them in this order. Each `usage` line is, verbatim, the code span at the start of one line of that file. */
// eslint-disable-next-line sort-keys -- the commands stay in the order of skills/tern-worktrees/SKILL.md, which `tern-wt --help` prints
export const COMMAND_USAGE = {
  create: {
    summary:
      "Make or reuse the worktree of a branch, an issue or a pull request, and open its tab.",
    usage: [
      "tern-wt create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]",
      "tern-wt create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]",
    ],
  },
  remove: {
    summary: "Tear down a managed worktree and close its tabs.",
    usage: ["tern-wt remove <path> [--force] [--close-busy-tabs] [--keep-tab]"],
  },
  list: {
    summary: "List the managed worktrees, and the omp-owned ones with --all.",
    usage: ["tern-wt list [--repo <dir>] [--all]"],
  },
  branches: {
    summary:
      "List the branches, open pull requests and worktrees of a repository.",
    usage: ["tern-wt branches --repo <dir> [--offline]"],
  },
  resolve: {
    summary:
      "Give the repository root, name, owner and GitHub origin of each directory.",
    usage: ["tern-wt resolve <dir>..."],
  },
  "issue-ref": {
    summary: "Parse one issue or pull request reference.",
    usage: ["tern-wt issue-ref -- <text>", "tern-wt issue-ref --stdin"],
  },
  repos: {
    summary: "List the GitHub repositories of your user and organizations.",
    usage: ["tern-wt repos"],
  },
  clone: {
    summary: "Clone a GitHub repository to the clone root.",
    usage: ["tern-wt clone <owner/name>"],
  },
  "new-repo": {
    summary: "Make a GitHub repository, then clone it.",
    usage: ["tern-wt new-repo <owner/name> --visibility private|public"],
  },
  config: {
    summary: "Print the options file with each default filled in.",
    usage: ["tern-wt config"],
  },
  setup: {
    summary: "Link tern-wt and the skill to this package.",
    usage: ["tern-wt setup [--remove-old-skill-link]"],
  },
} as const satisfies Readonly<Record<string, CommandUsage>>;

/**
 * Tells if `name` is a command with help.
 *
 * @param name - The name to look up in `COMMAND_USAGE`.
 * @returns True when `name` is a key of `COMMAND_USAGE`.
 */
const isCommand = (name: string): name is keyof typeof COMMAND_USAGE =>
  Object.hasOwn(COMMAND_USAGE, name);

/**
 * The text of `tern-wt --help`: each command with its summary.
 *
 * @returns The help text that lists each command with its summary.
 */
export const overview = (): string => {
  const width = Math.max(
    ...Object.keys(COMMAND_USAGE).map((name) => name.length)
  );

  const rows = Object.entries(COMMAND_USAGE).map(
    ([name, { summary }]) => `  ${name.padEnd(width)}  ${summary}\n`
  );

  return `tern-wt: git worktrees as Tern tabs. Each command below prints one JSON object.\n\nCommands:\n${rows.join("")}\nRun tern-wt <command> --help for the arguments of a command.\n`;
};

/**
 * The text of `tern-wt <command> --help`, or null for a name that is not a command.
 *
 * @param name - The name of the command that the help is for.
 * @returns The summary and usage lines of the command, or `null` when `name` is not a command.
 */
export const commandHelp = (name: string): string | null => {
  if (!isCommand(name)) {
    return null;
  }

  const { summary, usage } = COMMAND_USAGE[name];
  const lines = usage.map((line) => `  ${line}\n`).join("");

  return `${summary}\n\n${lines}`;
};
