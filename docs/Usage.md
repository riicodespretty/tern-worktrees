# Usage

## Open a worktree tab

### Pick a branch

1. Press `cmd+shift+w`. The branch picker opens over the focused pane, for the repository of that pane. The plugin finds the repository as follows:
   - When the pane has no working directory, the plugin uses the directory of its agent. When the agent has no known directory either, the plugin uses the first known directory of another pane in the same tab.
   - When that directory is not in a repository, the picker uses the session's first repository.
   - When the session does not contain a repository, the repo picker opens first.
2. Type to filter. The branch picker lists `New branch…`, `From issue…`, `Other repo…`, `Refresh list`, the open pull requests, then the branches. The label of a pull request row is `#<n> <title> · <branch>`, so you can also find the row by typing part of its branch name. A branch with a worktree shows `worktree` in dim text, which the filter does not read.
3. Press Enter on a branch or a pull request. To start a new branch from `origin/<default>`, press Enter on `New branch…` and type the name. When `tern-wt` refuses the name, a toast explains why, and the prompt reopens with the name that you typed. If you press Escape, or press Enter without a name, the plugin does not create a branch.

### How the branch list refreshes

The first time you open the branch picker for a repository in a Tern window, it waits until the branches and pull requests are loaded. The toast `Loading branches…` appears, then `Branches loaded`.

After that, the picker shows the last list immediately and loads a new list in the background, with a `Refreshing branches…` toast. A second toast then shows the result:

- `Branches changed: select Refresh list`: the new list has changes. Select `Refresh list` to see them. The picker reopens with the new list, but without the filter text that you typed.
- `Branches refreshed: no changes`: the last list is still current.
- An error toast with the cause: the refresh failed, and the picker still shows the last list.

### The new tab

While `tern-wt` prepares the worktree, a `Creating worktree <branch>…` or `Reusing worktree <branch>…` toast appears, then `Created worktree` or `Reused worktree` when the tab opens. The worktree tab is named after the branch. It opens in the session of its repository, or in a new session named after the repository when no such session exists. If the worktree already has a tab, the plugin focuses that tab. If the setup line cannot run, a `Setup not run: …` toast then replaces the previous toast and stays on screen.

### A branch in the main checkout

When the branch that you picked is checked out in the main checkout, the plugin opens the main checkout, with the toasts `Opening main checkout…` and `Opened main checkout`. The plugin does not move the main checkout. Its tab is not a worktree tab, so closing it does not open the teardown picker. In a picker, a path in your home folder starts with `~`.

## Open a worktree from the command palette

In a pane of a repository or of one of its worktrees, the command palette (`cmd+shift+p`) shows the `Worktrees` group. The group has a worktree row for every branch and every open pull request:

- Branch: `<repo>: <branch>`, with ` · worktree` at the end when the branch has a worktree.
- Pull request: `<repo>: #<n> <title>`.

Press Enter on a row to open its worktree tab. The rows of a repository appear only in its panes.

The rows refresh from local refs, without network traffic, at these times:

- A shell command or an agent turn ends in a pane of the repository.
- A pane of the repository is focused.
- The plugin creates or removes a worktree of the repository.

In the background, the plugin fetches from `origin` and lists the open pull requests at most once every Tern auto-fetch interval, which is the Tern setting `git.auto_fetch_minutes` (5 by default). The rows and the branch picker share one list, so opening the branch picker also updates the pull request rows. When `git.auto_fetch_minutes` is 0, only opening the branch picker updates them.

## Select a different repository

In the branch picker, select `Other repo…`. The repo picker lists the repositories that are open in a session (`Open sessions`), then the `GitHub` group with two items:

- `Browse GitHub repos…` lists the repositories of your GitHub user and organizations, grouped by owner. `tern-wt` clones the one that you select to the clone root, or reuses the clone there.
- `Create new GitHub repo…` asks for the owner, the name and the visibility (`Private` or `Public`), then creates the repository and clones it.

The branch picker of that repository opens next.

## Start work from an issue

Select `From issue…` in the branch picker, or `New worktree from issue` in the command palette (bind `plugin.tern-worktrees.from-issue` for a direct shortcut). If the clipboard text is a GitHub issue URL, the prompt starts with that URL. The plugin reads the clipboard with `pbpaste`, a macOS command. Paste the URL and press Enter, then edit or accept the suggested branch name in the second prompt. A pull request URL opens the pull request worktree.

For an issue in a different repository, the plugin uses an open session of that repository. When none is open and the clone root does not contain a clone of it, the plugin offers `Clone <owner>/<repo>` and clones only after you select it. The [skill](https://github.com/riicodespretty/tern-worktrees/blob/main/skills/tern-worktrees/SKILL.md#create) describes the rules for naming the branch and for reusing a branch.

## Relocate

A branch can have a worktree that is not in the worktree root, for example from Orca, or from `tern-wt` before you installed omp. When you pick that branch, a picker reads `Worktree of this branch is at <path>` and offers `Relocate to <path>`. Enter relocates, and Escape keeps the worktree where it is. The result of Relocate is always a linked worktree. An omp-owned worktree of the branch does not need to be relocated: `tern-wt` opens it where it is.

When git refuses the move, `tern-wt` recreates the worktree in the root with plain `git worktree add`. Any of these stops the rebuild, and the worktree stays where it is:

- a change
- a new file that git does not track
- a submodule commit that is work to lose
- a file in a submodule folder that is not initialized

What happens to an ignored file depends on its type:

- Files that are hard to rebuild, for example `.env` or `*.pem`, are copied into the new worktree and listed in `carried`. This includes files in submodules.
- An ignored folder that contains its own repository is copied into the new worktree as a whole.
- Build, install and tool output stays behind. The [Options file](Options-file.md) contains the list.

When a step after the copy fails, the error names the temporary folder that keeps the copies.

## Close a worktree tab

### Keep or tear down

When you close a worktree tab, a picker opens with the placeholder `Closing worktree tab · <path>` and two items. Keep worktree is the first item, so Enter keeps the worktree:

- Keep worktree: closes the tab and keeps the worktree.
- Tear down: checks the worktree first. When it has no work to lose, the tab closes immediately, and the teardown continues in the background. The dim text of the item says what the teardown policy does with the branch, for example `removes worktree, deletes branch in main checkout if merged` for a checkout. Tear down does not check what is running in the tab.

### What teardown deletes

Teardown deletes ignored build, install and tool output with the worktree. A hard-to-rebuild file stops the teardown, in the same way as an uncommitted change. The exception is a copy that is identical, byte for byte, to the file at the same path in the main checkout, for example the `.env` that an omp clone copied.

Teardown also deletes the new files that git does not track when their name or a folder in their path starts with a dot, for example `.DS_Store`, the files in `.claude/`, or a new workflow in `.github/workflows/`. To keep such a file, stage or commit it first. A nested repository stops teardown, even in a dot folder. The changed-file count of the worktree segment still includes these files.

### Keys and early tab close

Escape keeps the tab and the worktree. The picker has no `⌫` or `⌘⌫` keys: type to filter or use the arrow keys, then press Enter. When the tab closes before the picker opens, for example from the tab bar, the picker reads `Worktree tab closed · <path>` with the same items. This picker is focused when it opens, so a letter that you type can filter out Keep worktree.

### Teardown result

After the teardown, the toast title says what happened to the branch: `Deleted worktree and branch`, `Deleted worktree, kept branch: not merged`, or `Deleted worktree, kept branch`. Its second line names the steps that failed, for example `fetch failed`. When the teardown fails after the tab has closed, the toast reads `Teardown failed: <message>`, and the worktree stays.

### Work to lose stops the teardown

When the check finds work to lose, an error toast shows `Teardown failed: <cause>`. The cause lists at most 10 files and commits, then `and <n> more`. Hard-to-rebuild files take priority within that limit, but the cause lists them after the other entries. The tab stays open, and a second picker offers:

- Retry: runs the teardown again.
- Force delete: removes the worktree and discards its work to lose, then closes the tab. For a checkout, that work includes all stash entries and commits that exist only in the checkout, and the dim text reads `discards uncommitted work and unpushed commits`.

## Worktree segment and worktree widget

When the focused pane is in a worktree in the worktree root or in a managed checkout, the worktree segment shows the branch icon and the branch in the Plugin segments widget of the Tern widget bar. With `n` changed files, it adds `· <n>` in the warning color, for example `⎇ feat · 2`. Without changed files, the branch appears in the muted color. A detached `HEAD` shows `detached`. The count includes tracked changes, new files that git does not track and submodule changes, not ignored files. The segment updates when the plugin's list of worktrees changes. [Worktree variables](Worktree-variables.md) lists the times when the plugin refreshes that list.

The worktree widget shows the same text. To add it, run `Edit widgets…` from the command palette and add `tern-worktrees/worktree`. Click the segment or the widget to open the branch picker.

## Carly exports

The plugin provides the Carly exports `create`, `list` and `remove`. Each one runs the CLI command of the same name. For a new worktree with setup commands, the `create` export replies after the plugin types the commands or gives up, at most 30 s after the tab opens. `setup.typed` and `warnings` therefore mean the same as in the CLI output.

The `remove` export accepts a third argument, `closeBusyTabs`. Only `true` passes `--close-busy-tabs`. Otherwise, if a tab of the worktree is running a program, the export fails with `busy_tabs`.
