# Usage

## Open a worktree tab

1. Press `cmd+shift+w`. The branch picker opens over the focused pane, for the repository of that pane. When that pane has no working directory, the plugin uses the directory of its agent, else the first known directory of a different pane in its tab. When that directory is in no repository, the picker uses the session's first repository. When the session has no repository, the repo picker opens first.
2. Type to filter. The branch picker lists `New branch…`, `From issue…`, `Other repo…`, `Refresh list`, the open pull requests, then the branches. The label of a pull request row is `#<n> <title> · <branch>`, so you can also find the row when you type part of its branch name. A branch with a worktree shows `worktree` in dim text adjacent to its name. The filter reads only the row name, not the dim text.
3. Press Enter on a branch or a pull request. To start a new branch from `origin/<default>`, press Enter on `New branch…`. Type the branch name, then press Enter. When `tern-wt` refuses the name, a toast tells you why. The prompt then opens again and shows the name that you typed. If you press Escape, or press Enter with no name, the plugin makes no branch.

The first open of the branch picker for a repository in a Tern window waits for its branches and pull requests, with a `Loading branches…` toast. When the list is ready, a `Branches loaded` toast replaces it. Each subsequent open shows the last list at once and gets a new list in the background, with a `Refreshing branches…` toast. When the new list has changes, a `Branches changed: select Refresh list` toast shows, else `Branches refreshed: no changes`.

Select `Refresh list` to see a new list. Its icon is `repeat`. When the background refresh found changes before, the picker opens again with them at once. Else the picker closes, and the plugin gets a new list. A `Refreshing branches…` toast shows when the refresh starts a run, or joins a background run with no toasts. When the refresh joins the run of an open that shows that toast, no second toast shows. The picker then opens again with the new list and a `Branches refreshed` or `Branches refreshed: no changes` toast. When the refresh fails, an error toast gives the cause, and the picker opens again with the last list. The filter text that you typed does not stay.

While `tern-wt` makes the worktree, a `Creating worktree <branch>…` toast shows, or `Reusing worktree <branch>…` when the branch has a worktree. When it is done, a `Created worktree` or `Reused worktree` toast replaces it. The worktree tab opens with the name of the branch, in the session of its repository, else in a new session named after the repository. When the worktree has a tab, the plugin focuses that tab. The `Created worktree` or `Reused worktree` toast shows when the tab opens, before the plugin types the setup line. When the setup line cannot run, a `Setup not run: …` toast then replaces it and stays.

When the main checkout of the repository has the branch that you picked, the plugin opens the main checkout. An `Opening main checkout…` toast shows, then an `Opened main checkout` toast replaces it. The plugin focuses the tab of the main checkout, else it opens a tab there. The plugin does not move the main checkout, and the tab of the main checkout is not a worktree tab, so its close opens no teardown picker.

Each picker, prompt and confirmation of the plugin uses the Tern picker or the Tern prompt. In a picker, a path in your home folder starts with `~`.

## Open a worktree from the command palette

In a pane of a repository or of one of its worktrees, the command palette (`cmd+shift+p`) shows the `Worktrees` group. This group has a worktree row for each branch and each open pull request:

- `<repo>: <branch>`, with ` · worktree` at the end when the branch has a worktree.
- `<repo>: #<n> <title>` for a pull request.

Press Enter on a row to open its worktree tab, as the branch picker does. The rows of a repository show only in its panes.

The rows refresh from local refs, with no network traffic. This refresh runs when a shell command or an agent turn ends in a pane of the repository, and when one of its panes gets focus. It also runs after the plugin makes or removes a worktree, for the repository of that worktree only.

The fetch from `origin` and the list of open pull requests run at most one time in each Tern auto-fetch interval, the Tern setting `git.auto_fetch_minutes` (5 by default). The rows and the branch picker share one list of branches and pull requests. Each open of the branch picker fetches and lists the pull requests, and the auto-fetch interval starts again from it. Thus the pull request rows also update after an open of the branch picker. When you set `git.auto_fetch_minutes` to 0, Tern auto-fetch is off, the rows refresh from local refs only, and the pull request rows update only after an open of the branch picker.

`cmd+shift+w` also opens the branch picker. Use the branch picker to select `New branch…`, `From issue…`, `Other repo…` or `Refresh list`.

## Select a different repository

In the branch picker, select `Other repo…`. The repo picker shows:

- Each repository open in a session, in the `Open sessions` group.
- In the `GitHub` group, `Browse GitHub repos…`: the repositories of your GitHub user and organizations, grouped by owner. `tern-wt` clones the one you select to the clone root, or reuses the clone there. When GitHub lists no repository, a toast says so.
- In the `GitHub` group, `Create new GitHub repo…`, which asks for the owner, the name and the visibility (`Private` or `Public`), then makes the repository and clones it. When the name is empty, the plugin makes no repository.

The branch picker of that repository opens next.

## Relocate

A branch can have a worktree that is not in the worktree root, for example from Orca, or from `tern-wt` before you installed omp, in `~/.tern-wt/worktrees`. When you pick that branch, a picker reads `Worktree of this branch is at <path>` and offers `Relocate to <path>`. Enter relocates, and Escape keeps the worktree where it is. Relocate moves the worktree into the root. Relocate always makes a linked worktree, also when `create` makes ovnfs checkouts.

When git refuses the move, `tern-wt` makes the worktree again in the root with plain `git worktree add`, also in omp clone mode. Four types of work to lose in the first worktree stop the rebuild: a change, a new file that git does not track, a submodule commit that is work to lose, and a file in a submodule folder that is not initialized. Then the worktree stays where it is, and a message lists that work.

The submodule check is local. A submodule commit that no remote branch holds is work to lose, with one exception: `HEAD` of the main checkout records that commit, or a commit after it, for that submodule, at each depth, and the history of a ref or of `HEAD` in the submodule folder of the main checkout holds the recorded commit. The submodule folder of the worktree must hold that commit too. `tern-wt` does not need to fetch a release tag. A release tag does not count as holding a commit.

An omp-owned worktree of the branch needs no relocation: `tern-wt` opens its tab where it is.

Ignored files that are hard to rebuild, for example `.env` or `*.pem`, do not stop the rebuild. `tern-wt` copies them into the new worktree, in the submodules too, and lists them in `carried`. An ignored folder with a repository of its own goes whole, and its entry in `carried` ends with `/`. When a step after the copy fails, the error names the temporary folder that keeps the copies. Ignored build, install and tool output stays behind. An ignored file is such output in each of these cases:

- A part of its path is `node_modules`, `dist`, `build`, `coverage`, `.DS_Store`, `.cache`, `.next`, `.nuxt`, `.output`, `.turbo`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__` or `.venv`.
- A part of its path is a segment that the `rebuildable` key of the options file lists for the repository.
- Its name ends with `.tsbuildinfo`.

A file in a submodule folder that is not initialized is also hard to rebuild, but Relocate does not carry it: it stops the rebuild.

## Close a worktree tab

When you close a worktree tab, a picker opens with the placeholder `Closing worktree tab · <path>`. It shows two items. Keep worktree is the first item, so Enter keeps the worktree:

- Keep worktree: closes the tab and keeps the worktree.
- Tear down: removes the worktree, applies the teardown policy to its branch, then closes the tab. Tear down does not check what the tab runs.
  - Its dim text says what the teardown policy does with the branch, from `tern-wt config` when the picker opens. When the options file is invalid, it has no dim text. For a checkout, the dim text names the branch in the main checkout, for example `removes worktree, deletes branch in main checkout if merged`. `ovnfs rm` removes the branch of the checkout itself with the checkout.
  - Teardown deletes ignored build, install and tool output with the worktree. Hard-to-rebuild files stop the teardown, as uncommitted changes do: an ignored file that is hard to rebuild, and a file in a submodule folder that is not initialized.
  - A copy does not stop the teardown. A copy is a hard-to-rebuild file with the same bytes as the file at the same path in the main checkout, for example the `.env` that an omp clone copied. A changed copy stops the teardown.

Escape keeps the tab and the worktree. The picker has no `⌫` or `⌘⌫` keys. To select an item, type to filter the list or use the arrow keys. Then press Enter. When the picker fails to open, a toast shows the error. The tab closes, and the worktree stays.

While a teardown runs, a `Deleting worktree <branch>…` toast shows. After the teardown, the toast title tells you what the teardown did with the branch: `Deleted worktree and branch`, `Deleted worktree, kept branch: not merged`, or `Deleted worktree, kept branch`. Its second line names the steps that failed, for example `fetch failed`.

When the tab closes before the picker opens, for example from the tab bar, the picker reads `Worktree tab closed · <path>` and offers the same two items. Escape keeps the worktree. This picker gets the focus, so a key press meant for a pane goes to the picker. A typed letter can hide Keep worktree, so check the selected item before you press Enter.

When the teardown fails, for example because of uncommitted changes, a new file that git does not track, or an ignored `.env` file, an error toast gives the cause, `Teardown failed: <cause>`. For a worktree with work to lose, the cause lists the files and the commits, at most 10. It counts an `unpushed <commit>` or `stash <commit>` entry as a commit, for example `1 file and 2 commits with work to lose`. The hard-to-rebuild files get the first positions in the 10. For the entries that it does not show, the cause adds `and <n> more`. A second picker then shows the same `Teardown failed: <cause>` in its placeholder, for example `Teardown failed: 1 file with work to lose: ?? .setup-ran`, and offers:

- Retry: runs the teardown again.
- Force delete: removes the worktree and discards its work to lose. For a checkout, that work includes each stash entry and each commit that only the checkout holds. Such a commit is in the history of the `HEAD`, a branch or a tag of the checkout, and not in the history of a remote-tracking branch of the checkout after a `git fetch --prune origin` in the checkout, and the main checkout does not hold it. Its dim text then reads `discards uncommitted work and unpushed commits`.

Escape keeps the tab and the worktree.

## Worktree segment and worktree widget

When the pane with the focus is in a worktree in the worktree root or in a managed checkout, or in a folder of one, the worktree segment shows in the Plugin segments widget of the Tern widget bar. This holds for a managed worktree and for an omp-owned worktree. The segment shows the branch icon and the branch. When the worktree has `n` changed files, the segment adds `· <n>` and shows in the warning color, for example `⎇ feat · 2`. Without changed files, the segment shows the branch alone, in the muted color. A worktree with a detached `HEAD` shows `detached`.

The plugin also offers the worktree widget, with the same text and the branch icon. Tern shows a widget only when you put it in the widget bar. To add it, run `Edit widgets…` from the command palette and add `tern-worktrees/worktree`. The segment shows only while the bar holds the Plugin segments widget.

A pane in a folder that is not in the worktree root and not in a managed checkout shows no segment, and the worktree widget shows nothing. The count is the number of changed files that `tern-wt list --all` gives. The count includes changes to tracked files, staged or not, new files that git does not track, and submodule changes. Ignored files do not count. The segment changes when the plugin's list of worktrees changes, at the times that [Worktree variables](Worktree-variables.md) gives.

Click the segment or the widget to open the branch picker, as `cmd+shift+w` does.

## Start work from an issue

Select `From issue…` in the branch picker, or `New worktree from issue` in the command palette. Bind `plugin.tern-worktrees.from-issue` in Tern settings for a direct shortcut. The plugin reads the clipboard with `pbpaste`, a macOS command. The issue prompt starts with the clipboard text when it holds a GitHub issue URL. Paste the URL and press Enter, then edit or accept the suggested branch name in the second prompt.

For an issue in a different repository, the plugin uses an open repository session with a matching `origin`. When no session of that repository is open and the clone root has no clone of it, the plugin offers `Clone <owner>/<repo>` through the clone flow. It clones only after you select that action. A pull request URL opens the pull request worktree.

`tern-wt create --issue <url> [--repo <dir>]` makes or reuses the branch of a GitHub issue and opens its worktree tab. An issue number, `'#342'` or `342`, is an issue of the repository of `--repo`. Quote `#342` in a shell. Without a `--repo` of that repository, `create` uses `<cloneRoot>/<owner>/<repo>`. With no clone there, `create` fails with `not_cloned` and clones nothing.

The name is `fix/<n>-<words>` when the issue type is `Bug` or a label is in `issueBranch.fixLabels`, else `feat/<n>-<words>`. The words come from the title, in lowercase and without accents. The CLI drops a leading `[tag]`, issue numbers and the English words a, an, and, for, in, of, on, the, to. It keeps at most five words and 40 characters.

`create` reuses a related branch: a local or `origin` branch `fix/<n>` or `feat/<n>`, with or without words after `-`, or the branch that the HEAD of a managed checkout is on, and the name of the checkout does not count. `create` first reuses a related branch with a `ternIssue` that names this issue, then a related branch with no `ternIssue`. It does not reuse a related branch with a `ternIssue` that names a different issue, or that is not an issue reference. When a branch that `create` does not reuse has the name, the name gets `-2`, `-3` and so on.

`--branch` sets the name. `--suggest` prints the name and changes nothing. A pull request URL opens the pull request. `create` records the issue URL in the git setting `branch.<branch>.ternIssue` and writes nothing on GitHub. For a checkout, the setting is in the git folder of the checkout. A closed issue adds an `issue closed:` warning.

`tern-wt issue-ref --stdin` reads one issue or pull request reference on standard input and prints it as JSON. Spaces and line breaks around that text do not count, so `echo '#342' | tern-wt issue-ref --stdin` works.

## The lock of a checkout

While `create` opens or finishes a checkout, it holds a lock file in the lock folder. The lock folder is `<tern-wt folder>/locks`, and the tern-wt folder is `$TERN_WT_HOME`, else `~/.tern-wt`. `create` makes each of the two folders with mode 700 when it is not there. `create` and Relocate also make the tern-wt folder with mode 700 before they add a linked worktree in it, and `clone` before it adds a clone in it. A second `create` of the same checkout gives `path_conflict` with the lock file as `path`. Wait for the first `create` to end, then run `create` again.

`create` also gives `path_conflict`, with the folder as `path`, when the tern-wt folder or the lock folder is not safe for locks. That is a path that is not a folder, a folder that a different user owns, and a folder that the group or other users can write to. A tern-wt folder below a file, or below a folder that denies access to you, gives the same error. The tern-wt folder can be a symbolic link to a safe folder. `create` then holds the lock in the folder that the link goes to, and a lock file `path` is in that folder. A link to nothing, or links that make a loop, give the same error. The lock folder cannot be a link. `create` does not examine the folders above the tern-wt folder.

For a folder of your own that the group or other users can write to, run `chmod go-w <path>`, then run `create` again. On Linux, the tern-wt folder that an earlier version made with its first linked worktree can be a folder that the group can write to.
