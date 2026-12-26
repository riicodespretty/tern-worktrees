---
name: tern-worktrees
description: Use to create, list, relocate or tear down a branch worktree with its Tern tab through tern-wt, as a linked git worktree or an ovnfs checkout. Not for a temporary copy with no tab, which is ovnfs new. Replaces Orca worktrees.
---

# tern-worktrees

`tern-wt` creates managed worktrees and opens each one in a Tern tab. A managed worktree is either a linked worktree at `<root>/<repo>/<slug>` in the worktree root, or a checkout named `<repo>-<slug>`: an ovnfs copy-on-write checkout of the main checkout. `<repo>` is the folder name of the main checkout, and the slug is the branch name with every `/` changed to `-`.

## Rules

### Choice of tool

- Use `tern-wt` for work on a branch, a pull request or an issue in a Tern tab. Do not use `git worktree`, `omp worktree add` or `orca worktree` for it. `create` opens the worktree, `remove` tears it down, and `list`, `branches` and `resolve` find worktrees and repositories. You do not need `tern-wt` for a change in the main checkout itself, an omp task sandbox or a `/wt` session of omp.
- For a temporary copy without a tab, for example to try an idea, use `ovnfs new` directly. `tern-wt` does not list, open or remove that checkout. Choose a name that does not start with `<repo>-`, because `tern-wt` manages checkouts with names of that form. Run `ovnfs rm <name>` on every checkout that you opened, and on no other checkout.
- Do not run `ovnfs land`, `ovnfs apply` or `ovnfs rm` on a checkout that `tern-wt list` shows. `land` and `apply` write into the main checkout. Push the branch, then tear the checkout down with `tern-wt remove`.

### GitHub issues

- For work on a GitHub issue, run `tern-wt create --issue <url>`. Do not invent a branch name.
- To close the issue when the pull request merges, write `Closes <owner>/<repo>#<n>` in the pull request body. In the same repository, you can write `Closes #<n>`.

### Teardown and user consent

- Run `remove` only on a worktree that you created in this session, or on one that the user names.
- Pass `remove --force` only after the user confirms that the work to lose can be discarded. For a checkout, that work includes the commits and the stash entries that exist only in the checkout. `--force` does not close a tab that runs a program.
- Pass `remove --close-busy-tabs` only after the user confirms that `remove` can close the tabs that run a program. A confirmation for `--force` does not cover `--close-busy-tabs`, and a confirmation for `--close-busy-tabs` does not cover `--force`.
- On `busy_tabs`, show the user the programs in `error.blocks`. Do not add `--keep-tab` to skip that check unless the user confirms it.
- Tabs that `create` opens are yours to close (skill://tern-cli). `remove` closes them, but it first refuses with `busy_tabs` when one of them runs a program.

### `omp worktree clear`

- Run `omp worktree clear --dry-run` first, and read its list. Then run `omp worktree clear`. Do not run `omp worktree clear --all`.
  - In omp 19.4.0, `clear` deletes the git worktrees and ovnfs checkouts that omp considers orphaned, and does not check them for changes. `--all` deletes the live ones too.
  - omp can consider a live managed worktree in its root orphaned, for example with `worktree.useRelativePaths=true` or after the main checkout moved.

## Output

Every command prints one JSON object to standard output. `tern-wt --help` lists the commands, as do `-h`, `help` and a call without arguments. `tern-wt help <command>` and `tern-wt <command> --help` describe the arguments of one command. Help is plain text on standard output with exit 0, and it does not read the options file. An unknown command after `help` fails with `bad_args`.

- Exit 0: the result. The output of `create`, `remove`, `list`, `branches` and `repos` also contains `warnings`: the problems that did not stop the command. The output of `resolve`, `issue-ref`, `clone`, `new-repo`, `config` and `setup` does not contain `warnings`.
- Exit 1: `{"error":{"code":"<code>","message":"<text>", ...}}`, plus the message on standard error. Some codes add fields: see [Error codes](#error-codes).

## Commands

### `create`

`tern-wt create --repo <dir> (--branch <name> [--new] | --pr <number>) [--relocate] [--no-tab]`

`tern-wt create --issue <url|#n|n> [--repo <dir>] [--branch <name>] [--suggest] [--relocate] [--no-tab]`

`create` creates the managed worktree of a branch, or reuses the existing one. Then it opens a tab for the worktree, or focuses the tab that is already open.

#### Options of `create`

- `--repo`: a dir in the repository. Required for `--branch` without `--issue`, for `--pr`, and for an issue number.
- `--branch`: a local branch or a branch on `origin`. A name that git rejects fails with `bad_args`. With `--issue`, it sets the name, and `--new` is not needed.
- `--new`: create `--branch` as a new branch from `origin/<default>`.
  - A branch that already exists locally or on `origin` fails with `bad_args`, even when the branch has a worktree. A branch that a managed checkout is on fails with `bad_args` too.
  - For a repository with an `origin`, `create` also records the default branch in the git setting `branch.<branch>.gh-merge-base` of the worktree. `gh pr create` then uses that branch as the base there. For a checkout, the setting is in the git folder of the checkout. A failed write adds a warning.
- `--pr`: the branch of a pull request. A pull request from a fork gets the branch `pr-<number>`. When the head branch of a pull request from the same repository exists neither locally nor on `origin`, the error depends on the fetch of `origin`:
  - `git_failed` with the fetch failure, when the fetch failed.
  - `bad_args`, when the fetch did not fail: `origin` does not have the branch, for example because it was deleted.
- `--relocate`: move the worktree of the branch into the worktree root from a path outside the root. Pass it only after the user confirms the move. When git refuses the move, `create` recreates the worktree in the root with plain `git worktree add`:
  - Four types of work to lose in the first worktree stop it with `dirty_worktree`: a change, a new file that git does not track, a submodule commit that is work to lose (see `remove`), and a file in a submodule folder that is not initialized.
  - Ignored hard-to-rebuild files (see `remove`) do not stop it, because `create` copies them into the new worktree.
- `--no-tab`: skip the tab. `create` then does not type the setup commands: `setup.typed` is false, and the caller types `setup.line`.

#### Issue branches

- `--issue`: create or reuse the branch of a GitHub issue: a URL, `'#342'` or `342`. Quote `#342` in a shell. A number is an issue of the repository of `--repo`. Without a `--repo` of that repository, `create` uses `<cloneRoot>/<owner>/<repo>`. When that clone is missing, `create` fails with `not_cloned` and does not clone anything.
  - Name: `fix/<n>-<words>` when the issue type is `Bug` or a label is in `issueBranch.fixLabels`, otherwise `feat/<n>-<words>`. The words come from the title, in lowercase and without accents. A leading `[tag]`, issue numbers and English stop words (a, an, and, for, in, of, on, the, to) are left out. The name keeps at most five words and 40 characters of them.
  - Related branch: a local or `origin` branch `fix/<n>` or `feat/<n>`, with or without words after `-`. The branch that the HEAD of a managed checkout is on is also a related branch, and the name of the checkout does not count.
  - Reuse: `create` reuses the first match in this order:
    1. A related branch with a `ternIssue` that names this issue.
    2. A related branch without a `ternIssue`.
  - No reuse: `create` does not reuse a related branch with a `ternIssue` that names a different issue or is not an issue reference. When a branch that `create` does not reuse already has the name, the new name gets `-2`, `-3` and so on.
  - Error: when git cannot read the `ternIssue` of a related branch, `create` fails with `git_failed`.
  - Record: `create` records the issue URL in the git setting `branch.<branch>.ternIssue` of the worktree, and does not write anything on GitHub. For a checkout, the setting is in the git folder of the checkout.
  - A closed issue adds an `issue closed:` warning. A pull request URL opens the pull request as `--pr` does. `--issue` fails with `bad_args` when it is combined with `--pr` or `--new`.
- `--suggest`: with `--issue`, print the branch name and change nothing. `--suggest` does not fetch. Output: `{"branch", "issue": {"number", "url", "title"}, "repo", "warnings"}`.

#### Reuse of a worktree

- Reuse: when the branch has an omp-owned worktree, `create` reuses that worktree where it is, without `--relocate`. Reuse matches by branch.
- Reuse for `--pr <n>`: omp checks out pull request `<n>` on the branch `pr-<n>`. For a pull request from the same repository, `create` reuses omp's worktree on `pr-<n>` when both conditions are true:
  - No worktree has the head branch of the pull request.
  - The git config key `branch.pr-<n>.ompPrHeadRef` is not set or names the head branch.

  `branch` in the output is then `pr-<n>`.

- Main checkout: when the main checkout is on the branch, `create` opens the main checkout where it is. This rule also applies to the head branch of `--pr`. `--relocate` does not apply, because the main checkout does not move.

#### New checkouts

- ovnfs checkout: when the `ovnfs` binary is found and the options file key `checkout` is `auto`, the default, every new worktree is a checkout: an ovnfs copy-on-write checkout of the main checkout. Clone mode then does not apply.
  - Name: `<repo>-<slug>`, in the ovnfs mount folder. The name is lowercase, and every character other than a letter, a digit, `.`, `_` and `-` becomes `-`. When a different checkout already has the name, `create` fails with `path_conflict`.
  - Steps: `create` runs `ovnfs new <main> --name <repo>-<slug> --rev <commit>`, then `git switch` in the checkout. It does not write a branch, commit or file into the main checkout.
  - Existing worktree: `create` reuses the managed checkout that is on the branch. A branch that is checked out in a linked worktree or in the main checkout still opens there, and `--relocate` creates a linked worktree.
  - Error: when ovnfs fails, `create` fails with `ovnfs_failed` and does not fall back to a linked worktree.
- Left checkout: a managed checkout that has the name and a detached `HEAD` was left by an earlier `create`. When it has work to lose, `create` fails with `dirty_worktree` and changes nothing. Otherwise `create` puts it on the branch with `git switch`, or with `gh pr checkout` for a pull request from a fork, and returns `status: "created"`. The checkout can already have a local branch with the name:
  - With `--new`, `create` deletes that local branch first and starts the branch at `<start>`.
  - Without `--new`, for a branch that is not a fork pull request, `create` switches to that local branch. It fast-forwards the branch to `<start>` when the branch is behind. When the branch has commits that `<start>` does not contain, `create` keeps it as it is and adds the warning `branch <branch> not moved to <start>: its tip <commit> has commits that <start> does not hold`.
- Recovery: when `git switch` or `gh pr checkout` fails and `ovnfs rm` cannot remove the new checkout, the error message ends with `run create again to finish it, or remove <path>`.
- Remote-tracking start ref: in a left checkout, a remote-tracking start ref can point to a commit that the main checkout does not have. `create` then fails with `git_failed` in three cases:
  - The fetch of `origin` in the checkout fails.
  - The fetch refspecs of `origin` in the checkout do not write that ref, or one of them starts with `^`.
  - The ref belongs to a different remote.

  The message ends with `<ref> of the checkout holds <commit>, which <ref> of the main checkout does not hold: push that commit, then remove <path>`. Push that commit before you remove the checkout, because `remove` does not count it as work to lose.

  A remote-tracking start ref whose commit exists in the main checkout does not stop `create`, even after a force push of the branch. A start ref that a successful fetch of `origin` writes does not stop it either, because `origin` has its commit.

- Lock: while `create` opens or finishes a checkout, it holds the lock file `<repo>-<slug>.lock` in the lock folder, `<tern-wt folder>/locks`. The tern-wt folder is `$TERN_WT_HOME`, or `~/.tern-wt` when that is not set. When one of the two folders is missing, `create` creates it with mode 700. `create` and Relocate also create the tern-wt folder with mode 700 before they add a linked worktree in it, and `clone` does so before it adds a clone in it.

#### New linked worktrees

- In clone mode (the omp setting `worktree.clone` is true in the repository), `create` creates a linked worktree with `omp worktree add`, which includes the ignored files of the main checkout ([Work with omp and ovnfs](https://github.com/riicodespretty/tern-worktrees/blob/main/docs/Work-with-omp-and-ovnfs.md#omp)). Every line that omp prints to standard error, for example that the clone fell back to a checkout, becomes a warning that starts with `omp:`. When `omp config list --json` fails in the repository, `create` uses plain git and adds a warning that starts with `omp config list`.
- Pool: a new linked worktree uses the pool worktree of the repository when one exists (see `warm`). When git refuses that, `create` runs plain `git worktree add`, and the result is the same.

#### Fetch and setup commands

- Fetch: `create --branch` fetches `origin` only when the repository has not fetched the URL of `origin` in the last 120 s. The comparison ignores the user part of the URL. `--pr` and `--issue` always fetch.
- Setup commands: for a new worktree, `create` opens the tab and waits at most 30 s for its shell prompt. Then it types the setup commands of the repository into the tab (see [Options file](#options-file)). The commands run in the tab, and `create` does not wait for them to complete.

#### Output of `create`

Output: `{"path", "branch", "repo", "owner", "kind", "status", "carried", "setup", "tab", "warnings"}`, plus `issue` (`{"number", "url", "title"}`) for an issue reference.

- `owner`: `tern` for a managed worktree (a linked worktree or a checkout), `omp` for an omp-owned worktree, as in `list`, and `main` for the main checkout. It is `omp` for a reused omp-owned worktree and for the omp checkout of a pull request.
- `kind`: `linked` for a linked worktree, `checkout` for a checkout, null for the main checkout.
- `status`: `created`, `reused` or `relocated`. For an omp-owned worktree and for the main checkout, it is `reused`, and `path` is the path of that worktree or checkout.
- `carried`: the ignored files, as paths in the worktree, that a rebuilt relocation copied into the new worktree. Empty otherwise. An entry that ends with `/` is an ignored folder with a repository of its own, which Relocate copies whole. When the new worktree already has a file at that path, the copy stays in the temporary folder, and `create` adds a `not carried:` warning.
- `setup`: `{"line", "typed"}`, or null. It is null unless `status` is `created`, `origin` is a GitHub URL, and the options file lists commands for its name with owner.
  - `line`: the setup commands of the repository, with `&&` between them.
  - `typed`: true when `create` typed the line into the tab that it opened. When the tab was already open, when the prompt does not appear within 30 s, or when Tern fails after it opened the tab, `typed` is false with a `setup not run:` warning, and the worktree stays.
- `tab`: `{"session", "block", "opened"}`, or null. It is null with `--no-tab`, and when Tern fails, which adds a `tab not opened:` warning. `opened` is false when `create` focused a tab that was already open.

### `remove`

`tern-wt remove <path> [--force] [--close-busy-tabs] [--keep-tab] [--dry-run]`

`remove` removes the managed worktree at `<path>` and closes its tabs. Then it applies the teardown policy to the branch. A path that is not a managed worktree fails with `not_managed` (see [Error codes](#error-codes)).

#### Options of `remove`

- `--force`: remove the worktree even when it has work to lose. It deletes all hard-to-rebuild files with the worktree. It does not skip the busy check.
- `--close-busy-tabs`: skip the busy check and close the other busy panes. It does not skip `dirty_worktree`.
- `--keep-tab`: keep the tabs open. It also skips the busy check, because it does not close any pane.
- `--dry-run`: run every check of work to lose, busy tabs and `not_managed`, and change nothing. It does not use the network or check whether the branch is merged. A locked worktree without `--force` fails with `git_failed` and a message of `tern-wt`, not the text of git. The output is that of a real run, but with `branchDeleted: false`, `branchKept: null`, an empty `closedBlocks` and `dryRun: true`. A real run can still refuse after a dry run that did not.

#### Work to lose

- A worktree with work to lose fails with `dirty_worktree` and stays. `remove` checks for that work before git or ovnfs removes anything. Push the work first, or pass `--force`. These items are work to lose:
  - A changed file.
  - A new file that git does not track. It does not count when its name or a folder in its path starts with a dot, for example `.claude/settings.local.json`: teardown deletes it. Stage or commit such a file to keep it. A nested repository counts, even in a dot folder.
  - A submodule commit that is not on any remote branch, with one exception that a later bullet describes.
  - A hard-to-rebuild file.
- For a checkout, `remove` also stops on every commit and stash entry that exists only in the checkout. Each one is an entry in `changes`:
  - `unpushed <commit>`: a commit in the history of the `HEAD`, a branch or a tag of the checkout. After a `git fetch --prune origin` in the checkout, it is not in the history of a remote-tracking branch of the checkout. The main checkout does not have it either: the commit is missing from its object store, or only its `refs/remotes/ovnfs/` refs contain it.
  - `stash <commit>`: a stash entry of the checkout that the main checkout does not have.

  A commit or a stash entry that the checkout got from the main checkout when it opened does not count while the object store of the main checkout still has it.

- A submodule commit that is not on any remote branch is work to lose, with one exception. It does not count when all three conditions are true:
  - `HEAD` of the main checkout records that commit or a commit that contains it.
  - The history of a ref or of `HEAD` in the submodule folder of the main checkout contains the recorded commit.
  - The submodule folder of the worktree contains the recorded commit too.

  The submodule check uses only local git data and does not fetch.

- A hard-to-rebuild file is an ignored file that is not build, install or tool output, or a file in a submodule folder that is not initialized. An ignored file is such output when a part of its path is in the built-in list or in the `rebuildable` list of the repository, or when its name ends with `.tsbuildinfo` (see [Options file](#options-file)).
- Teardown deletes build, install and tool output with the worktree. Every other ignored file, for example `.env`, is hard to rebuild.
  - Copy: a hard-to-rebuild file can have the same bytes as the file at the same path in the main checkout, or in the same submodule of the main checkout. Such a file is a copy, and teardown deletes it with the worktree.
  - Folder: an entry of `hardToRebuild` or of `carried` that ends with `/` is a nested repository, or a folder that `tern-wt` cannot read. Teardown stops on such a folder, and Relocate carries a nested repository whole.

#### Busy panes

- Before it removes anything, `remove` reads what every terminal pane in the worktree runs, including parked panes.
  - A pane is idle when it does not run a program, or when its program is a shell at its prompt that has not started a process. A shell is at its prompt when it does not have a foreground process, or when the shell itself is the foreground process.
  - Every other pane makes `remove` fail with `busy_tabs`, even with `--force`, and the worktree and its branch stay. A job in the background, for example `npm run dev &`, makes a pane busy.
  - A prompt theme that starts a helper process, for example `gitstatusd`, makes even an idle shell busy. `--close-busy-tabs` skips the busy check for all panes, including such a pane.
  - The pane that runs this `tern-wt remove` (`$TERN_PANE`) is idle only when it is a shell that runs this `tern-wt remove` and nothing more. Your own agent pane therefore causes `busy_tabs`. Even with `--close-busy-tabs`, `remove` keeps that pane open and adds the warning `block <id> not closed: it runs this tern-wt remove`.
  - When `remove` cannot inspect a pane, it fails with `tern_failed` before it removes anything, even with `--force`.

#### Removal

- Linked worktree teardown: `remove` moves the worktree to `<worktree root>/.trash/<uuid>`, and a background `git worktree remove` deletes it there.
- Worktree left in the trash folder: in a rare case, `remove` must move the worktree back but cannot, because the move fails or a new file or folder exists at its path. The worktree then stays in that `.trash` folder, locked. `list` does not show it, and the `git_failed` message names the folder. To get it back, run `git worktree unlock <folder>`, then `git worktree move <folder> <path>`.
- Checkout teardown: `remove` first checks for busy tabs and for work to lose. Then it runs `ovnfs rm --force <name>`, closes the tabs, and applies the teardown policy. Even with `--force`, `tern-wt` writes to the main checkout in only one way: the teardown policy can delete a local branch (see [Branch of a checkout](#branch-of-a-checkout)). `ovnfs rm` removes its own `ovnfs/<name>` remote from the main checkout.
- When git refuses the removal, for example of a locked worktree, `remove` fails with `git_failed` and the message of git, and the worktree stays. A submodule path in the index that is not valid UTF-8 also fails with `git_failed`.

#### Output of `remove`

Output: `{"removed", "repo", "branch", "branchDeleted", "branchKept", "closedBlocks", "warnings"}`.

- `repo`: the main checkout of the removed worktree.
- `branch`: null for a detached `HEAD`.
- `branchKept`: the reason why `remove` kept the branch. It is null when `remove` deleted the branch, and for a detached `HEAD`.
  - `policy`: the teardown policy is `worktree`.
  - `not_merged`: the branch is not merged, or the merge check failed. The warning is `kept local branch <branch>: not merged`.
  - `not_deleted`: git refused to delete the branch. The warning is `branch <branch> not deleted: <reason>`. This value also means that the local branch moved during the teardown, with the warning `branch <branch> not deleted: it moved during the teardown`. For a checkout, that is the branch of the main checkout.
- `warnings`: the warning about the branch comes first.

#### Branch of a checkout

For a checkout, the teardown policy applies to the local branch of the main checkout that has the same name as the branch of the checkout. The merge check tests the HEAD commit of the checkout.

- Policy `worktree`: `remove` keeps that branch, and `branchKept` is `policy`.
- Policies `worktree+merged-branch` and `worktree+branch`: `remove` deletes that branch only when the HEAD commit of the checkout contains its tip. Otherwise `branchKept` is `not_deleted` with the warning `branch <branch> not deleted: the main checkout has commits on it that the checkout does not hold`.
- A moved branch stays: `git branch -D` runs only while the branch still points at the tip that the check tested.
- A branch that is missing from the main checkout: it existed only in the checkout, and `ovnfs rm` removed it. `branchDeleted` is true for every policy.

### `list`

`tern-wt list [--repo <dir>] [--all]`

`list` lists the managed worktrees: first the linked worktrees, then the managed checkouts, with both groups sorted by path. With `--repo`, it shows only the worktrees of the repository that contains `<dir>`. For a `<dir>` in a checkout, `list` uses the folder that ovnfs opened the checkout on.

- `--all`: include the omp-owned worktrees, at all depths in the worktree root. An omp-owned worktree is a worktree in the omp worktree root that is not at `<root>/<repo>/<slug>`. `tern-wt` opens it, but does not remove it. `list` does not search inside a worktree or a main checkout, and it does not add checkouts that `tern-wt` does not manage.

Output: `{"root", "checkoutRoot", "warnings", "worktrees": [{"path", "repo", "branch", "dirty", "changed", "owner", "kind"}]}`.

- `repo`: the main checkout.
- `branch`: null for a detached `HEAD`.
- `changed`: the number of files with changes. Every changed or new file counts once, and submodule changes count too.
- `dirty`: true when `changed` is more than 0.
- `owner`: `tern` for a managed worktree (a linked worktree or a managed checkout), and `omp` for an omp-owned worktree.
- `kind`: `linked` for a linked worktree, `checkout` for a managed checkout.
- `checkoutRoot`: the folder that contains the ovnfs checkouts, even before the first one exists. Null when checkouts are off.
- `warnings`: empty when git counts all worktrees and `ovnfs status` does not fail. The start of an entry shows its type:
  - `changed files not counted in <path>:`, then the git error: git cannot count the changes of that worktree, for example because a submodule has a broken `.git` file. The worktree stays in `worktrees`. Its `changed` does not include the submodules, and it is 0 when git cannot count the changes even without the submodules.
  - `ovnfs status failed:`: only `ovnfs status` failed. `checkoutRoot` is then the folder of the first checkout, or null when no checkout exists.

### `branches`

`tern-wt branches --repo <dir> [--offline]`

`branches` lists the branches, the open pull requests and the worktrees of the repository that contains `<dir>`. For a `--repo` dir in a checkout, `branches` uses the folder that ovnfs opened the checkout on.

- `--offline`: read only local refs. It does not run `git fetch --prune origin`, does not list the open pull requests, and does not ask GitHub for the default branch. `prs` is `[]`, and `branches` has the branches on `origin` as of the last fetch. When `origin/HEAD` is unset, `default` is the current branch.

Output: `{"repo", "name", "default", "branches", "prs": [{"number", "title", "branch", "fork"}], "prsFailed", "worktrees": [{"branch", "path", "main", "managed", "owner", "kind"}], "warnings"}`.

- `branches`: sorted by the date of the last commit on the branch, newest first. The list contains the local branches, the branches on `origin`, and the branch of every managed checkout that is not a local branch or a branch on `origin`. A branch appears only once. `branches` does not fetch in a checkout.
- `worktrees`: the managed checkouts come last, sorted by path, with the branch of their `HEAD`.
  - `main`: true for the main checkout.
  - `managed`: true for a managed worktree (a linked worktree or a managed checkout).
  - `owner`: `tern` for a managed worktree, `omp` for an omp-owned worktree, and null for a worktree that is not in the worktree root.
  - `kind`: null for the main checkout, `linked` for every other git worktree, and `checkout` for a managed checkout.
- `prsFailed`: true when `gh pr list` failed. Then `prs` is `[]` and `warnings` has an entry that starts with `pr list failed:`. `prsFailed` is false with `--offline`, and when `origin` is not a GitHub repository.

### `resolve`

`tern-wt resolve <dir>...`

`resolve` finds the repository of every dir that you pass. A `<dir>` that starts with `~/`, or is `~`, is in the home folder. The `dir` field contains the dir as passed.

Output: `{"repos": [{"dir", "root", "name", "owner", "origin"}]}`.

- `root`, `name`, `owner` and `origin` are null for a dir that is not in a repository.
- `owner` is the GitHub owner of `origin`. It is also null for a repository without a GitHub `origin`.
- `origin` is the GitHub name with owner of `origin` in lowercase, and null for a repository without a GitHub `origin`.
- For a dir in an ovnfs checkout, `root` is the main checkout of the folder that ovnfs opened the checkout on.

### `issue-ref`

`tern-wt issue-ref -- <text>`

`tern-wt issue-ref --stdin`

`issue-ref` reads one issue or pull request reference, without git or the network. It fails with `bad_args` when `--stdin` is combined with a text argument, or when the number of text arguments without `--stdin` is not 1.

- `--stdin`: read the text from standard input, so that it does not appear in a process list. The window half passes the clipboard text that way. Spaces and line breaks around the text do not count, so `echo` and a here-string work.

Output: `{"ref": {"kind", "number", "repo"}}`, or `{"ref": null}` for text that is not a reference.

- `kind`: `issue` or `pr`.
- `repo`: the name with owner in lowercase, or null for `#342` or `342`.

### `repos`

`tern-wt repos`

`repos` lists the GitHub repositories of the GitHub user and of all its organizations.

Output: `{"owners", "repos": [{"nameWithOwner", "isPrivate", "description", "local"}], "warnings"}`.

- `owners`: the GitHub user, then every GitHub organization of that user. An owner that `gh` cannot list is left out, with a warning.
- `local`: the clone of the repository in the clone root. As in `clone`, the match ignores the difference between uppercase and lowercase letters in the name with owner.
  - It is null when nothing exists at the clone path.
  - It is also null when something other than the clone exists at that path, even an empty folder. For such a path, `clone` fails with `path_conflict`.

### `clone`

`tern-wt clone <owner/name>`

The owner starts with a letter or digit. The owner and the name use only letters, digits, `.`, `_` and `-`. The name does not start with `-`, and it is not `.` or `..`. A name with owner that breaks these rules fails with `bad_args`.

`clone` clones the GitHub repository to `<cloneRoot>/<owner>/<name>`, or reuses the existing clone. A checkout at that path is the clone when the GitHub URL of its `origin` names the repository. The match ignores the difference between uppercase and lowercase letters in the name with owner. Output: `{"root", "cloned"}`.

### `new-repo`

`tern-wt new-repo <owner/name> --visibility private|public`

`new-repo` creates a GitHub repository with a README, then clones it. It checks the clone path first, so it does not create a repository when it fails with `path_conflict`. The name with owner follows the same rules as for `clone`. Run it only when the user asks for a new repository. Output: `{"root", "nameWithOwner"}`.

### `config`

`tern-wt config`

`config` prints the options file with all defaults filled in. Output: `{"checkout", "cloneRoot", "hotkeys": {"new"}, "issueBranch": {"fixLabels"}, "pool", "rebuildable", "setup", "teardown"}`. See [Options file](#options-file). An invalid file fails with `config_invalid`, as it does for every command.

### `setup`

`tern-wt setup [--remove-old-skill-link]`

`setup` links `~/.local/bin/tern-wt` to the CLI and `~/.agents/skills/tern-worktrees` to this skill, both in the package that it runs from. The plugin runs it every time it loads in a Tern window. A second run changes nothing. When a file or a folder that is not a symbolic link exists at a link path, `setup` fails with `path_conflict` and changes nothing.

- `--remove-old-skill-link`: remove the skill link of earlier versions at `~/.omp/agent/skills/tern-worktrees`, not its target. Pass it only after the user confirms the removal.

Output: `{"links": [{"path", "target", "action"}], "oldSkillLink"}`, with `action` `created`, `kept` or `replaced`.

- `oldSkillLink`: `{"path", "target", "action"}` for the skill link of earlier versions at `~/.omp/agent/skills/tern-worktrees`. The output contains this field only when that path is a symbolic link to a `tern-worktrees` folder that contains `SKILL.md` or no longer exists. `action` is `kept`, or `removed` with the flag.

### `serve`

`tern-wt serve`

`serve` reads one request `{"id", "argv", "input"}` per line of standard input, with `input` optional. It runs the requests at the same time and writes one line `{"id", "code", "stdout", "stderr"}` per request, with the output that `tern-wt <argv>` prints. For a line that is not a valid request, it returns the `bad_args` envelope, with the `id` of the line when that is an integer, and null otherwise. When standard input ends, `serve` exits with 0 after it has answered every request. 125 s after the end of standard input, it ends the processes that its requests still wait for and exits with 124, without an answer for those requests. The plugin uses `serve`, so an agent does not need it.

### `warm`

`tern-wt warm --repo <dir>`

`warm` creates the pool worktree `<worktree root>/.pool/<repo>` of the repository: a detached linked worktree at `origin/HEAD`, or at the `HEAD` of the main checkout without `origin/HEAD`. The next `create` of a linked worktree moves it to the new path and switches it to the branch, so that it does not need to copy every file. `create` starts `warm` in the background after it adds a linked worktree. `list`, `branches` and `create` do not show or count the pool worktree. When the folder at the pool path is not a worktree of the repository, `warm` fails with `path_conflict`.

Output: `{"warmed", "reason"}`.

- `warmed`: the path of the pool worktree, or null.
- `reason`: one of these values:
  - `created`: `warm` created the pool worktree.
  - `updated`: `warm` moved it to the commit.
  - `ready`: it is already at the commit, or another running `warm` is writing it.
  - `off`: the options file key `pool` is false.
  - `checkout`: ovnfs creates the worktrees.
  - `clone`: omp clone mode creates the worktrees.
  - `submodules`: the repository has a `.gitmodules` file.

## Error codes

| Code | Added fields | Next step |
| --- | --- | --- |
| `bad_args` |  | Fix the arguments that the message names. An unknown command, and a launcher that does not find Bun (`bun not found`), also fail with this code. |
| `config_invalid` |  | Show the user the message, which names the file and the key. |
| `not_a_repo` |  | Pass a dir in a git repository. A submodule folder, a bare repository, a folder that contains a bare repository named `.git`, and a linked worktree of a main checkout that keeps its git folder elsewhere also fail with this code. |
| `not_cloned` | `path`, `repo` | Show the user `path`. Run `tern-wt clone <repo>` only after the user confirms. Then rerun `create --issue`. |
| `not_managed` |  | `remove` acts only on a managed worktree. Get the paths from `list`. For the causes, see [`not_managed`](#not_managed). |
| `path_conflict` | `path` | Show the user `path`. Keep it as it is. For the causes in `create`, see [`path_conflict`](#path_conflict). |
| `worktree_exists_elsewhere` | `existing`, `target` | Ask the user, then rerun `create` with `--relocate`. |
| `dirty_worktree` | `existing`, `files`, `changes`, `hardToRebuild` | Show the user `files`. For `remove`, ask before `--force`. For the fields and the next step of every command, see [`dirty_worktree`](#dirty_worktree). |
| `busy_tabs` | `blocks` | Show the user the `block`, `tab`, `session` and `process` (`pid`, `name`) of every entry. `tab` and `session` are null for a parked pane. The error does not include the arguments or the folder of a program, so a secret on its command line stays out of the output. Ask the user to stop those programs, or ask before `--close-busy-tabs`. `--force` does not skip this check. |
| `git_failed` |  | Show the user the message. For `remove`, ask before `--force`. |
| `gh_failed` |  | Show the user the message. Check `gh auth status`. |
| `omp_failed` |  | Show the user the message. omp is installed but `omp config list --json` failed, so the worktree root is unknown. `create`, `remove`, `list` and `branches` then fail. Fix omp, then rerun the command. |
| `ovnfs_failed` |  | Show the user the message of ovnfs. To create linked worktrees instead, the user can set `checkout` to `linked` in the options file. `list`, `branches` and `resolve` fail with this code when `ovnfs ls` fails, rather than hide the managed checkouts. |
| `tern_failed` |  | Show the user the message. Check that Tern is running. For `remove`, the inspection of a pane failed: rerun `remove`. |

When `create` fails after a rebuilt relocation copied the ignored files, the error also has the field `staging`: the temporary folder that keeps those copies. The message names it. Show the user that folder, and do not delete it.

### `not_managed`

`remove` fails with this code for these paths:

- A path that is not in the worktree root and is not a managed checkout.
- A path that is not the top folder of a worktree.
- The main checkout.
- An omp-owned worktree.
- A checkout that is not managed, for example the checkout of an agent or of omp. A checkout is managed only when ovnfs opened it on a main checkout and its name starts with `<repo>-`.

`create` fails with this code for a new or relocated linked worktree of a main checkout that keeps its git folder elsewhere.

### `path_conflict`

`create` also fails with this code in these cases:

- A different checkout already has the name `<repo>-<slug>`. A managed checkout with the name and a detached `HEAD` does not cause this code: `create` finishes that checkout, or fails with `dirty_worktree` when it has work to lose.
- A different `create` is still opening or finishing the checkout. `path` is its lock file. Wait for the first `create` to end, then rerun `create`.
- The tern-wt folder or its lock folder `locks` is not safe for locks. `path` is the folder. Do not change the folder. Show the user `path`. The folder is not safe in these cases:
  - It is not a folder.
  - A different user owns it.
  - The group or other users can write to it. For a folder of the user, suggest `chmod go-w <path>`.
  - A parent of it is a file or a folder that denies access to this user.

### `dirty_worktree`

- `files`: all entries. An entry `!! <path>` is a hard-to-rebuild file: an ignored file, or a file in a submodule folder that is not initialized.
- `changes`: the entries without `!! `. An entry `unpushed <commit>` without a `<sub>:` prefix is a commit of the checkout, and an entry `stash <commit>` is a stash entry of the checkout.
- `hardToRebuild`: the paths of the `!! ` entries.

The cause and the next step depend on the command:

- `remove` stops on all work to lose. For a checkout, push the branch, then rerun `remove`. Ask before `--force`.
- Relocate stops on `changes` and on files in a submodule folder that is not initialized. Its `hardToRebuild` lists only the files in such a folder, because Relocate carries the ignored hard-to-rebuild files into the new worktree.
- `create` fails with this code, with an empty `hardToRebuild`, when a checkout that an earlier `create` left has work to lose. Ask the user to push or discard that work, or ask before `remove --force` on that checkout. Then rerun `create`.

## Options file

The `config` command prints the options file with all defaults filled in. [Options file](https://github.com/riicodespretty/tern-worktrees/blob/main/docs/Options-file.md) describes its folder (`TERN_PLUGIN_DATA`, `TERN_CONFIG_DIR`, `XDG_STATE_HOME`) and all its keys: `checkout`, `teardown`, `pool`, `cloneRoot`, `hotkeys.new`, `issueBranch.fixLabels`, `setup` and `rebuildable`. With an invalid file, every command fails with `config_invalid`.

## Environment

- Worktree root: `$TERN_WT_HOME/worktrees` when `TERN_WT_HOME` is set. Otherwise it is omp's default worktree root when an omp binary is on disk, or `~/.tern-wt/worktrees` when it is not. [Work with omp and ovnfs](https://github.com/riicodespretty/tern-worktrees/blob/main/docs/Work-with-omp-and-ovnfs.md) explains the omp rule.
- Tern binary: the first of these that applies:
  1. `$TERN_BIN`, when it is set.
  2. `$TERN_EXE` (the `tern` that started the pane), when it names an executable file.
  3. `/Applications/Tern.app/Contents/MacOS/tern`, when it is on disk.
  4. `tern` from `PATH`.
- `TERN_WT_OMP`: the omp binary, when it is set. Otherwise `tern-wt` uses `omp` from the absolute folders of `PATH`.
- `TERN_WT_OVNFS`: the ovnfs binary, when it is set. Otherwise `tern-wt` uses `ovnfs` from the absolute folders of `PATH`, which `bin/tern-wt` extends with `~/Library/Application Support/Tern/ovnfs/bin`.
- Bun: `bin/tern-wt` runs the first Bun that it finds, in this order: `bun` from `PATH`, `~/.vite-plus/bin/bun`, `/opt/homebrew/bin/bun`, `~/.bun/bin/bun`, and the mise shim `~/.local/share/mise/shims/bun`. When it does not find Bun, it fails with `bad_args` and `bun not found`.
