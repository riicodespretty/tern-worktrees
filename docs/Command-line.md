# Command line

The plugin runs the `tern-wt` CLI, and agents run it directly. The [agent skill](https://github.com/riicodespretty/tern-worktrees/blob/main/skills/tern-worktrees/SKILL.md) is the full reference for each command: its arguments, its output fields, the next step for each error code, and the rules agents follow for teardown.

| Command     | What it does                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `create`    | Makes or reuses the managed worktree of a branch, an issue or a pull request, and opens its tab. |
| `remove`    | Tears down a managed worktree as the teardown policy says, and closes its tabs.                  |
| `list`      | Lists the managed worktrees, with the number of changed files of each.                           |
| `branches`  | Lists the branches, the open pull requests and the worktrees of a repository.                    |
| `resolve`   | Gives the repository root, name, owner and GitHub `origin` of each directory.                    |
| `issue-ref` | Reads one issue or pull request reference, with no git and no network.                           |
| `repos`     | Lists the GitHub repositories of your user and organizations.                                    |
| `clone`     | Clones a GitHub repository to the clone root.                                                    |
| `new-repo`  | Makes a GitHub repository, then clones it.                                                       |
| `config`    | Prints the options file with each default filled in.                                             |
| `setup`     | Links `~/.local/bin/tern-wt` and the skill to the package that it runs from.                     |

Each command prints one JSON object. `tern-wt --help` lists the commands and `tern-wt <command> --help` gives the arguments of one, as plain text with exit 0. On failure it exits 1 with one of these error codes: `bad_args`, `config_invalid`, `not_a_repo`, `not_cloned`, `not_managed`, `path_conflict`, `worktree_exists_elsewhere`, `dirty_worktree`, `busy_tabs`, `git_failed`, `gh_failed`, `omp_failed`, `ovnfs_failed`, `tern_failed`.

## Carly exports

The plugin also gives Carly the exports `create`, `list` and `remove`, which run the CLI commands of the same names. For a new worktree with setup commands, the `create` export replies when the plugin typed them into the tab or gave up, at most 30 s after the tab opened, so `setup.typed` and `warnings` mean what they mean in the CLI output.

The `remove` export gets a third argument, `closeBusyTabs`: only `true` passes `--close-busy-tabs`. Without it, a tab of the worktree that runs a program stops the export with `busy_tabs`.
