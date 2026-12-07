---
name: tern-worktrees
description: Use to create, list, relocate or tear down git worktrees as Tern tabs with tern-wt. Replaces Orca worktrees.
---

# tern-worktrees

`tern-wt` keeps git worktrees in the worktree root and opens each one in a Tern tab. The worktree root is `$TERN_WT_HOME/worktrees` when `TERN_WT_HOME` is set. Else, when omp is installed, it is omp's default worktree root, usually `~/.omp/wt`: `$OMP_WORKTREE_DIR`, else the omp setting `worktree.base`, else the `wt` folder of the omp data folder, which follows `PI_CONFIG_DIR`, `OMP_PROFILE` and `$XDG_DATA_HOME/omp` as omp does. Else it is `~/.tern-wt/worktrees`. A tern-managed worktree is at `<root>/<repo>/<slug>`, where `<repo>` is the folder name of the main checkout and the slug is the branch name with each `/` changed to `-`. Each other worktree in the omp worktree root is omp-owned: `tern-wt` opens it, and does not remove it.

## Rules

- Use `tern-wt` for worktrees, not `git worktree` or `orca worktree`.
- For work on a GitHub issue, run `tern-wt create --issue <url>`. Do not make up a branch name.
- Close the issue from the pull request body with `Closes <owner>/<repo>#<n>`, or `Closes #<n>` in the same repository.
- Run `remove` only on a worktree you created in this session, or one the user names.
- Pass `remove --force` only after the user says yes: it discards uncommitted work. It does not close a tab that runs a program.
- On `busy_tabs`, show the user `error.blocks`. Pass `--close-busy-tabs` only after the user agrees. Do not retry with `--keep-tab`.
- Tabs that `create` opens are yours to close (skill://tern-cli). `remove` closes them, and first refuses with `busy_tabs` when one runs a program.
- Do not run `omp worktree clear` without `--dry-run` first. With or without `--all`, it deletes each worktree that omp sees as orphaned, and omp can see a live tern-managed worktree as orphaned, for example with `worktree.useRelativePaths=true` or after the main checkout moved.

## Output

Each command prints one JSON object to standard output. `tern-wt --help` (also `-h`, `help` or no arguments) lists the commands, and `tern-wt help <command>` or `tern-wt <command> --help` gives the arguments of one command. Help is plain text on standard output with exit 0. It does not read the options file. An unknown command after `help` gives `bad_args`.

- Exit 0: the result. Read its `warnings`. Each warning is a problem that did not stop the command.
- Exit 1: `{"error":{"code":"<code>","message":"<text>", ...}}`, plus the message on standard error. Some codes add fields: see [Error codes](#error-codes).

When omp is on disk but `omp config list --json` fails in `/`, the worktree root is unknown: `create`, `remove`, `list` and `branches` fail with `omp_failed`. `~/.tern-wt/worktrees` is the root only when no omp binary is on disk.

When ovnfs checkouts are on and `ovnfs ls` fails, `list`, `branches` and `resolve` fail with `ovnfs_failed` rather than hide the managed checkouts. When only `ovnfs status` fails, `list` still answers with a `warnings` entry that starts with `ovnfs status failed:`, and `checkoutRoot` is the folder of the first checkout, or null with no checkout.

## Commands

### `create`

`tern-wt create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]`

`tern-wt create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]`

Makes the tern-managed worktree of a branch, or reuses it. Then opens its tab, or focuses the tab that is open. When the branch has an omp-owned worktree, `create` reuses that worktree where it is, with no `--relocate`. Reuse matches by branch: omp checks out pull request `<n>` on the branch `pr-<n>`. For `--pr <n>` of a pull request from the same repository, when no worktree has its head branch, `create` reuses omp's worktree on `pr-<n>` when the git config key `branch.pr-<n>.ompPrHeadRef` is not set or names the head branch. `branch` in the output is then `pr-<n>`.

When the main checkout has the branch, also the head branch of `--pr`, `create` opens the main checkout where it is. `--relocate` does not apply: the main checkout does not move.

When the `ovnfs` binary is found and the options file key `checkout` is `auto`, the default, each new worktree is a checkout: an ovnfs copy-on-write checkout of the main checkout. Its name is `<repo>-<slug>`, in the ovnfs mount folder. The name is lowercase, and each character other than a letter, a digit, `.`, `_` and `-` becomes `-`. `create` runs `ovnfs new <main> --name <repo>-<slug> --rev <commit>`, then `git switch` in the checkout. It writes no branch, commit or file into the main checkout. A branch that a linked worktree or the main checkout holds still opens there, and `--relocate` makes a linked worktree. `create` reuses the managed checkout that is on the branch. When a different checkout has the name, `create` gives `path_conflict`. An ovnfs error gives `ovnfs_failed`, and `create` makes no linked worktree as a fallback.

When omp is installed and the omp setting `worktree.clone` is true in the repository, `create` makes the worktree with `omp worktree add`, also when `TERN_WT_HOME` is set. A rebuilt relocation uses plain git. The new worktree starts as a copy-on-write clone of the main checkout, so it has the ignored files of the main checkout, for example `.env` and `node_modules`. The clone also copies the `.git` file of each submodule, which then points to no git folder. `create` deletes each of these files, copies the submodule git folders of the main checkout into the git folder of the worktree, and runs `git submodule update`. Thus git works in each submodule, each submodule is at the recorded commit, and the files of the clone stay. A new branch gets the same upstream as plain `git worktree add -b` gives it, `origin/<default>` with the git defaults. Each line that omp prints to standard error, for example that the clone fell back to a checkout, becomes a warning that starts with `omp:`. When `omp config list --json` fails in the repository, `create` uses plain git and adds a warning that starts with `omp config list`. omp moves an invalid `.omp/config.yml` of the repository aside to `.omp/config.yml.broken-<id>` when it reads it.

When ovnfs makes the worktrees, clone mode does not apply.

- `--repo`: a dir in the repository. Required for `--branch` without `--issue`, for `--pr`, and for an issue number.
- `--branch`: a local branch or a branch on `origin`. A name that git rejects gives `bad_args`. With `--issue`, it sets the name, and no `--new` is needed.
- `--new`: make `--branch` a new branch from `origin/<default>`. When the branch is local or on `origin`, `--new` gives `bad_args`, also when the branch has a worktree. A checkout of the repository on the branch also gives `bad_args`.
- `--pr`: the branch of a pull request. A pull request from a fork gets the branch `pr-<number>`. When the head branch of a pull request from the same repository is not local and not on `origin`, `--pr` gives `git_failed` with the fetch failure when the fetch of `origin` failed, else `bad_args`: `origin` does not have the branch, for example because it was deleted.
- `--issue`: make or reuse the branch of a GitHub issue: a URL, `'#342'` or `342`. Quote `#342` in a shell. A number is an issue of the repository of `--repo`. Without a `--repo` of that repository, `create` uses `<cloneRoot>/<owner>/<repo>`, and with no clone there it gives `not_cloned` and clones nothing. The name is `fix/<n>-<words>` when the issue type is `Bug` or a label is in `issueBranch.fixLabels`, else `feat/<n>-<words>`. The words come from the title in lowercase and without accents, with no leading `[tag]`, no issue numbers and no English stop words (a, an, and, for, in, of, on, the, to). They are at most five words and 40 characters. A related branch is a local or `origin` branch `fix/<n>` or `feat/<n>`, with or without words after `-`, or the branch of a managed checkout with the checkout name of that branch. `create` reuses a related branch with a `ternIssue` that names this issue first, then a related branch with no `ternIssue`. It does not reuse a related branch with a `ternIssue` that names a different issue or is not an issue reference. When a branch that `create` does not reuse has the name, the name gets `-2`, `-3` and so on. `create` records the issue URL in the git setting `branch.<branch>.ternIssue` of the worktree, and writes nothing on GitHub. For a checkout, the setting is in the git folder of the checkout. A closed issue adds an `issue closed:` warning. A pull request URL opens the pull request as `--pr` does. `--issue` gives `bad_args` with `--pr` or `--new`.
- `--suggest`: with `--issue`, print the branch name and change nothing. It does not fetch. Output: `{"branch", "issue": {"number", "url", "title"}, "repo", "warnings"}`.
- `--relocate`: move the worktree of the branch into the worktree root from a path that is not in the root. Pass it only after the user says yes. When git refuses the move, `create` makes the worktree again in the root with plain `git worktree add`. Four types of work to lose in the first worktree stop it with `dirty_worktree`: a change, a new file that git does not track, a submodule commit that is work to lose (see `remove`), and a file in a submodule folder that is not initialized. Ignored hard-to-rebuild files (see `remove`) do not stop it: `create` copies them into the new worktree.
- `--no-tab`: skip the tab. `create` then types no setup commands: `setup.typed` is false, and the caller types `setup.line`.

For a new worktree, `create` opens the tab and waits a maximum of 30 s for its shell prompt. Then it types the setup commands of the repository into the tab (see [Options file](#options-file)). The commands run in the tab, and `create` does not wait for them to complete.

Output: `{"path", "branch", "repo", "owner", "kind", "status", "carried", "setup", "tab", "warnings"}`, plus `issue` (`{"number", "url", "title"}`) for an issue reference.

- `owner`: `tern` for a tern-managed worktree, a checkout included, `omp` for an omp-owned worktree, as in `list`, and `main` for the main checkout. A reused omp-owned worktree and the omp checkout of a pull request give `omp`.
- `kind`: `linked` for a linked worktree, `checkout` for a checkout, null for the main checkout.
- `status`: `created`, `reused` or `relocated`. For an omp-owned worktree and for the main checkout, `reused` with its `path`.
- `carried`: the ignored files, as paths in the worktree, that a rebuilt relocation copied into the new worktree. Empty otherwise. When the new worktree has a file at that path, the copy stays in the temporary folder, with a `not carried:` warning.
- `setup`: `{"line", "typed"}`, or null. `line` holds the setup commands of the repository, with `&&` between them. `typed` is true when `create` typed the line into the tab it opened. `setup` is null unless `status` is `created`, `origin` is a GitHub URL, and the options file lists commands for its name with owner. When the tab was open before, no prompt shows in 30 s, or Tern fails, `typed` is false with a `setup not run:` warning, and the worktree stays.
- `tab`: `{"session", "block", "opened"}`, or null with a `tab not opened:` warning. `opened` is false when `create` focused a tab that was open before.

### `remove`

`tern-wt remove <path> [--force] [--close-busy-tabs] [--keep-tab]`

Removes the tern-managed worktree at `<path>`, closes its tabs, then applies the teardown policy to its branch. An omp-owned worktree gives `not_managed`. `--keep-tab` keeps the tabs open. A worktree with work to lose gives `dirty_worktree` and stays: a changed file, a new file that git does not track, a submodule commit that is work to lose, or a hard-to-rebuild file. `remove` checks for that work before git removes anything. A submodule commit that no remote branch holds is work to lose. It is not work to lose when `HEAD` of the main checkout records it, or a commit after it, and the submodule folders of the main checkout and of the worktree hold the recorded commit. The submodule check uses only local git data and fetches nothing. A hard-to-rebuild file is an ignored file that is hard to rebuild, or a file in a submodule folder that is not initialized. An ignored file is build, install or tool output when a part of its path is `node_modules`, `dist`, `build`, `coverage`, `.DS_Store`, `.cache`, `.next`, `.nuxt`, `.output`, `.turbo`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__` or `.venv`, or a segment that the `rebuildable` key of the options file lists for the repository, or its name ends with `.tsbuildinfo`. That output goes with the worktree. Each other ignored file, for example `.env`, is hard to rebuild. An entry of `hardToRebuild` that ends with `/` is a folder: a nested repository, or a folder that `remove` cannot read. A hard-to-rebuild file with the same bytes as the file at the same path in the main checkout, or in the same submodule of the main checkout, is a copy and goes with the worktree. `--force` deletes all of them. A refusal of git, for example for a locked worktree, gives `git_failed` with the message of git, and the worktree stays. A submodule path in the index that is not valid UTF-8 also gives `git_failed`.

Before it removes anything, `remove` reads what each terminal pane in the worktree runs, parked panes included. A pane is idle when it runs no program, or when its program is a shell at its prompt that started no process. A shell is at its prompt with no foreground process, or when it holds its own terminal. Each other pane gives `busy_tabs`, also with `--force`, and the worktree and its branch stay. A job in the background, for example `npm run dev &`, makes a pane busy. A prompt theme that starts a helper process, for example `gitstatusd`, also makes an idle shell busy, and `--close-busy-tabs` then passes it. The pane that runs this `tern-wt remove` (`$TERN_PANE`) is idle only when it is a shell that runs this `tern-wt remove` and nothing else. Your own agent pane thus gives `busy_tabs`. In each mode, `remove` keeps that pane open and gives the warning `block <id> not closed: it runs this tern-wt remove`. `--close-busy-tabs` skips that check and closes the other busy panes. It does not skip `dirty_worktree`. `--keep-tab` skips the check too, because it closes no pane. An inspection that fails gives `tern_failed` before anything is removed, also with `--force`.

Output: `{"removed", "repo", "branch", "branchDeleted", "branchKept", "closedBlocks", "warnings"}`. `repo` is the main checkout of the removed worktree. `branch` is null for a detached `HEAD`. `branchKept` tells why `remove` kept the branch: `policy` for the teardown policy `worktree`, `not_merged` for a branch that is not merged, also when the merge check failed, and `not_deleted` when `git branch -D` failed. It is null when `remove` deleted the branch, and for a detached `HEAD`. A branch that the policy keeps because it is not merged adds the warning `kept local branch <branch>: not merged`, and a failed delete adds `branch <branch> not deleted: <reason>`. That warning comes first in `warnings`.

### `list`

`tern-wt list [--repo <dir>] [--all]`

- `--all`: also list the omp-owned worktrees, at all depths in the worktree root. `list` does not look in a worktree or a main checkout. It adds no checkout that `tern-wt` does not manage.

Output: `{"root", "checkoutRoot", "warnings", "worktrees": [{"path", "repo", "branch", "dirty", "changed", "owner", "kind"}]}`. Without `--all`, `list` shows the tern-managed worktrees only: the linked worktrees, then the managed checkouts, sorted by path. With `--repo`, `list` shows only the worktrees of the repository that contains `<dir>`. A `<dir>` in a checkout counts as the folder that the checkout was opened on.

- `repo`: the main checkout.
- `branch`: null for a detached `HEAD`.
- `changed`: the number of files with changes. Each changed or new file counts one time, and submodule changes also count.
- `dirty`: true when `changed` is more than 0.
- `owner`: `tern` for a tern-managed worktree, a managed checkout included, and `omp` for an omp-owned worktree.
- `kind`: `linked` for a linked worktree, `checkout` for a managed checkout.
- `checkoutRoot`: the folder that holds the ovnfs checkouts, also before the first one. Null when checkouts are off.
- `warnings`: one entry for each worktree in the output where git cannot count the changes, for example because a submodule has a broken `.git` file. The entry starts with `changed files not counted in <path>:` and gives the git error. That worktree stays in `worktrees`. Its `changed` does not include the submodules, and it is 0 when git cannot count the changes without the submodules too. Empty when git counts all worktrees.

### `branches`

`tern-wt branches --repo <dir> [--offline]`

- `--offline`: read only local refs. It does not run `git fetch --prune origin`, does not list the open pull requests, and does not ask GitHub for the default branch. `prs` is `[]`, and `branches` has the branches on `origin` as of the last fetch. When `origin/HEAD` is unset, `default` is the current branch.

Output: `{"repo", "name", "default", "branches", "prs": [{"number", "title", "branch", "fork"}], "prsFailed", "worktrees": [{"branch", "path", "main", "managed", "owner", "kind"}], "warnings"}`. `main` is true for the main checkout. `owner` is `tern` for a tern-managed worktree, a managed checkout included, `omp` for an omp-owned worktree, and null for a worktree that is not in the worktree root. `managed` is true for a tern-managed worktree. `kind` is null for the main checkout, `linked` for each other git worktree, and `checkout` for a managed checkout. The managed checkouts come last, sorted by path, with the branch of their `HEAD`. A `--repo` dir in a checkout counts as the folder that the checkout was opened on. `branches` is sorted by the date of the last commit on each branch, newest first. It has the local branches, the branches on `origin`, and the branch of each managed checkout that is not in the two, each once. No fetch runs in a checkout. `prsFailed` is true when `gh pr list` failed. Then `prs` is `[]` and `warnings` has an entry that starts with `pr list failed:`. `prsFailed` is false with `--offline`, and when `origin` is not a GitHub repository.

### `resolve`

`tern-wt resolve <dir>...`

Output: `{"repos": [{"dir", "root", "name", "owner", "origin"}]}`. `root`, `name`, `owner` and `origin` are null for a dir that is not in a repository. `origin` is the GitHub name with owner of `origin` in lowercase, and null for a repository without a GitHub `origin`. A `<dir>` that starts with `~/`, or is `~`, is in the home folder. `dir` gives it as passed. For a dir in an ovnfs checkout, `root` is the main checkout of the repository of the folder that the checkout was opened on.

### `issue-ref`

`tern-wt issue-ref -- <text>`

Reads one issue or pull request reference, with no git and no network. Output: `{"ref": {"kind", "number", "repo"}}`, or `{"ref": null}` for text that is not a reference. `kind` is `issue` or `pr`. `repo` is the name with owner in lowercase, or null for `#342` or `342`. A count of arguments other than 1 gives `bad_args`.

### `repos`

`tern-wt repos`

Output: `{"owners", "repos": [{"nameWithOwner", "isPrivate", "description", "local"}], "warnings"}`. `owners` is the GitHub user, then each GitHub organization of that user. `local` is the clone of the repository in the clone root. It is null when nothing is at the clone path, and also when the path holds something else, an empty folder included. In that case, `clone` gives `path_conflict`. `local` follows the same rule as `clone`: the match ignores the difference between uppercase and lowercase letters in the name with owner.

### `clone`

`tern-wt clone <owner/name>`. The owner starts with a letter or digit. The owner and the name use only letters, digits, `.`, `_` and `-`. The name does not start with `-`, and it is not `.` or `..`. A name with owner that breaks these rules gives `bad_args`.

Clones the GitHub repository to `<cloneRoot>/<owner>/<name>`, or reuses the clone there. A checkout at that path is the clone when the GitHub URL of its `origin` names the repository. The match ignores the difference between uppercase and lowercase letters in the name with owner. Output: `{"root", "cloned"}`.

### `new-repo`

`tern-wt new-repo <owner/name> --visibility private|public`

Makes a GitHub repository with a README, then clones it. It checks the clone path first, so a `path_conflict` makes no repository. The name with owner follows the rule of `clone`. Run it only when the user asks for a new repository. Output: `{"root", "nameWithOwner"}`.

### `config`

`tern-wt config`

Output: the options file with each default filled in, `{"checkout", "cloneRoot", "hotkeys": {"new"}, "issueBranch": {"fixLabels"}, "rebuildable", "setup", "teardown"}`. See [Options file](#options-file). An invalid file gives `config_invalid`, as for each command.

### `tern-wt setup`

`tern-wt setup [--remove-old-skill-link]`

Links `~/.local/bin/tern-wt` to the CLI and `~/.agents/skills/tern-worktrees` to this skill, the two in the package that it runs from. The plugin runs it each time it loads in a Tern window. A second run changes nothing. Output: `{"links": [{"path", "target", "action"}], "oldSkillLink"}`, with `action` `created`, `kept` or `replaced`. A file or a folder that is not a symbolic link at a link path gives `path_conflict`, and `setup` then changes nothing.

- `oldSkillLink`: `{"path", "target", "action"}` for the skill link of earlier versions at `~/.omp/agent/skills/tern-worktrees`. It shows only when that path is a symbolic link to a `tern-worktrees` folder that holds `SKILL.md` or is gone. `action` is `kept`, or `removed` with the flag. Else the output has no `oldSkillLink`.
- `--remove-old-skill-link`: remove that link, not its target. Pass it only after the user says yes.

## Error codes

| Code                        | Added fields                                    | Next step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bad_args`                  |                                                 | Fix the arguments from the message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `config_invalid`            |                                                 | Show the user the message, which names the file and the key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `not_a_repo`                |                                                 | Pass a dir in a git repository.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `not_cloned`                | `path`, `repo`                                  | Show the user `path`. Run `tern-wt clone <repo>` only after the user says yes, then run `create --issue` again.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `not_managed`               |                                                 | `remove` acts only on a tern-managed worktree, not on an omp-owned one. Get the paths from `list`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `path_conflict`             | `path`                                          | Show the user `path`. Keep it as it is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `worktree_exists_elsewhere` | `existing`, `target`                            | Ask the user, then run `create` again with `--relocate`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dirty_worktree`            | `existing`, `files`, `changes`, `hardToRebuild` | Show the user `files`. An entry `!! <path>` is a hard-to-rebuild file: an ignored file, or a file in a submodule folder that is not initialized. `changes` holds the entries without `!! `, and `hardToRebuild` holds the paths of the `!! ` entries. Relocate stops on `changes` and on files in a submodule folder that is not initialized, and its `hardToRebuild` lists only the files in such a folder. It carries the ignored hard-to-rebuild files into the new worktree. `remove` stops on all work to lose. For `remove`, ask before `--force`. |
| `busy_tabs`                 | `blocks`                                        | Show the user each `block`, `tab`, `session` and `process` (`pid`, `name`, `argv`, `cwd`). `tab` and `session` are null for a parked pane. Ask the user to stop those programs, or ask before `--close-busy-tabs`. `--force` does not pass it.                                                                                                                                                                                                                                                                                                           |
| `git_failed`                |                                                 | Show the user the message. For `remove`, ask before `--force`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `gh_failed`                 |                                                 | Show the user the message. Check `gh auth status`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `omp_failed`                |                                                 | Show the user the message. omp is installed but `omp config list --json` failed, so the worktree root is unknown. Fix omp, then run the command again.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ovnfs_failed`              |                                                 | Show the user the message of ovnfs. To make linked worktrees, the user can set `checkout` to `linked` in the options file.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `tern_failed`               |                                                 | Show the user the message. Check that Tern runs. For `remove`, the inspection of a pane failed: run it again.                                                                                                                                                                                                                                                                                                                                                                                                                                            |

An error from `create` after a rebuilt relocation copied the ignored files adds the field `staging`: the temporary folder that keeps those copies. The message names it. Tell the user, and do not delete that folder.

## Options file

The file is `config.json` in the plugin data dir, the first of:

1. `$TERN_PLUGIN_DATA`, when set.
2. `$TERN_CONFIG_DIR/plugin-data/tern-worktrees`, when `TERN_CONFIG_DIR` is set.
3. `~/Library/Application Support/Tern/plugin-data/tern-worktrees` on macOS, and `${XDG_STATE_HOME:-~/.local/state}/tern/plugin-data/tern-worktrees` on other systems.

An invalid file makes each command fail with `config_invalid`. The keys:

- `checkout`: `auto`, the default, makes each new managed worktree as a checkout when the `ovnfs` binary is found. `linked` makes linked worktrees, and then no command starts an ovnfs process. A checkout that `tern-wt` made before stays on disk, `create` does not reuse it, and `list` and `branches` do not show it. Set `auto` again to reuse it or list it.
- `teardown`: the teardown policy. It sets what `remove`, and the close of a worktree tab, do to the branch. `worktree` keeps the branch. `worktree+merged-branch`, the default, deletes a merged branch. `worktree+branch` deletes the branch. A branch is merged when it is an ancestor of `origin/<default>`, or when its tip is the head commit of a merged pull request or an ancestor of that commit.
- `cloneRoot`: the dir for `clone` and `new-repo`, an absolute path or a path that starts with `~`. The default is `~/Developer`.
- `hotkeys.new`: the Tern key chords that open the branch picker. The default is `["cmd+shift+w"]`.
- `issueBranch.fixLabels`: the labels that give an issue branch the `fix/` prefix. Uppercase and lowercase letters are the same. The default is `["bug", "fix", "regression", "hotfix"]`. With `[]`, only the issue type `Bug` gives `fix/`.
- `setup`: the setup commands of each repository, for example `{"virtusize/aoyama": ["npm ci", "npm run build"]}`. The key is the name with owner of the repository. Uppercase and lowercase letters in the key are the same. The value is a list of shell commands without line breaks, and an empty list runs nothing. The default is `{}`. For a new worktree only, `create` and the Tern plugin type the commands of its repository into the new worktree tab as one line, with `&&` between them.
- `rebuildable`: more path segments of ignored build, install or tool output for each repository, for example `{"virtusize/aoyama": ["test-results", "server.log"]}`. The key is the name with owner from the GitHub URL of `origin`, and uppercase and lowercase letters are the same. A segment is not empty, has no `/`, and is not `.` or `..`. An ignored file with such a segment in its path goes with the worktree at teardown, and Relocate does not carry it. A broad segment, for example `src`, makes teardown delete each ignored file below it, also `src/secret.pem`. The default is `{}`.
