# Usage

## Open a worktree tab

1. Press `cmd+shift+w`. The branch picker opens over the focused pane, for the repository of that pane. When that pane has no working directory, the plugin uses the directory of its agent, else the first known directory of a different pane in its tab. When that directory is in no repository, the picker uses the session's first repository. When the session has no repository, the repo picker opens first.
2. Type to filter. The branch picker lists `New branch…`, `From issue…`, `Other repo…`, `Refresh list`, the open pull requests, then the branches. The label of a pull request row is `#<n> <title> · <branch>`, so you can also find the row when you type part of its branch name. A branch with a worktree shows `worktree` in dim text, which the filter does not read.
3. Press Enter on a branch or a pull request. To start a new branch from `origin/<default>`, press Enter on `New branch…` and type the name. When `tern-wt` refuses the name, a toast tells you why, and the prompt opens again with the name that you typed. Escape, or Enter with no name, makes no branch.

The first open of the branch picker for a repository in a Tern window waits for its branches and pull requests, with a `Loading branches…` toast, then `Branches loaded`. Each subsequent open shows the last list at once and gets a new list in the background, with a `Refreshing branches…` toast. When the new list has changes, a `Branches changed: select Refresh list` toast shows, else `Branches refreshed: no changes`. Select `Refresh list` to see the new list. The picker opens again with it, without the filter text that you typed. When a refresh fails, an error toast gives the cause, and the picker shows the last list.

While `tern-wt` makes the worktree, a `Creating worktree <branch>…` or `Reusing worktree <branch>…` toast shows, then `Created worktree` or `Reused worktree` when the tab opens. The worktree tab opens with the name of the branch, in the session of its repository, else in a new session named after the repository. When the worktree has a tab, the plugin focuses that tab. When the setup line cannot run, a `Setup not run: …` toast then replaces it and stays.

When the main checkout has the branch that you picked, the plugin opens the main checkout, with the toasts `Opening main checkout…` and `Opened main checkout`. The plugin does not move the main checkout, and its tab is not a worktree tab, so its close opens no teardown picker. In a picker, a path in your home folder starts with `~`.

## Open a worktree from the command palette

In a pane of a repository or of one of its worktrees, the command palette (`cmd+shift+p`) shows the `Worktrees` group, with a worktree row for each branch and each open pull request: `<repo>: <branch>`, with ` · worktree` at the end when the branch has a worktree, and `<repo>: #<n> <title>`. Press Enter on a row to open its worktree tab. The rows of a repository show only in its panes.

The rows refresh from local refs, with no network traffic, when a shell command or an agent turn ends in a pane of the repository, when one of its panes gets focus, and after the plugin makes or removes a worktree of the repository. The fetch from `origin` and the list of open pull requests run at most one time in each Tern auto-fetch interval, the Tern setting `git.auto_fetch_minutes` (5 by default). The rows and the branch picker share one list, so each open of the branch picker also updates the pull request rows. With `git.auto_fetch_minutes` 0, only an open of the branch picker updates them.

## Select a different repository

In the branch picker, select `Other repo…`. The repo picker shows each repository open in a session (`Open sessions`), then in the `GitHub` group `Browse GitHub repos…` and `Create new GitHub repo…`. Browse lists the repositories of your GitHub user and organizations, grouped by owner, and `tern-wt` clones the one you select to the clone root, or reuses the clone there. Create asks for the owner, the name and the visibility (`Private` or `Public`), then makes the repository and clones it. The branch picker of that repository opens next.

## Start work from an issue

Select `From issue…` in the branch picker, or `New worktree from issue` in the command palette (bind `plugin.tern-worktrees.from-issue` for a direct shortcut). The prompt starts with the clipboard text when it holds a GitHub issue URL. The plugin reads the clipboard with `pbpaste`, a macOS command. Paste the URL and press Enter, then edit or accept the suggested branch name in the second prompt. A pull request URL opens the pull request worktree.

For an issue in a different repository, the plugin uses an open session of that repository. When none is open and the clone root has no clone of it, the plugin offers `Clone <owner>/<repo>` and clones only after you select it. The [skill](https://github.com/riicodespretty/tern-worktrees/blob/main/skills/tern-worktrees/SKILL.md#create) gives the rules of the branch name and of the reuse of a branch.

## Relocate

A branch can have a worktree that is not in the worktree root, for example from Orca, or from `tern-wt` before you installed omp. When you pick that branch, a picker reads `Worktree of this branch is at <path>` and offers `Relocate to <path>`. Enter relocates, and Escape keeps the worktree where it is. Relocate always makes a linked worktree. An omp-owned worktree of the branch needs no relocation: `tern-wt` opens it where it is.

When git refuses the move, `tern-wt` makes the worktree again in the root with plain `git worktree add`. A change, a new file that git does not track, a submodule commit that is work to lose, and a file in a submodule folder that is not initialized stop the rebuild, and the worktree stays where it is. Ignored files that are hard to rebuild, for example `.env` or `*.pem`, go into the new worktree, in the submodules too, and show in `carried`. An ignored folder with a repository of its own goes whole. Ignored build, install and tool output stays behind: the [Options file](Options-file.md) gives the list. When a step after the copy fails, the error names the temporary folder that keeps the copies.

## Close a worktree tab

When you close a worktree tab, a picker opens with the placeholder `Closing worktree tab · <path>` and two items. Keep worktree is the first item, so Enter keeps the worktree:

- Keep worktree: closes the tab and keeps the worktree.
- Tear down: checks the worktree first. When it has no work to lose, the tab closes at once, and the worktree and its branch go behind it. Its dim text says what the teardown policy does with the branch, for example `removes worktree, deletes branch in main checkout if merged` for a checkout. Tear down does not check what the tab runs.

Teardown deletes ignored build, install and tool output with the worktree. A hard-to-rebuild file stops it, as an uncommitted change does, but a copy does not: a copy has the same bytes as the file at the same path in the main checkout, for example the `.env` that an omp clone copied.

Teardown also deletes the new files that git does not track when their name or a folder in their path starts with a dot, for example `.DS_Store`, the files in `.claude/`, or a new workflow in `.github/workflows/`. To keep such a file, stage or commit it first. A nested repository stops teardown, also in a dot folder. The changed-file count of the worktree segment still includes these files.

Escape keeps the tab and the worktree. The picker has no `⌫` or `⌘⌫` keys: type to filter or use the arrow keys, then press Enter. When the tab closes before the picker opens, for example from the tab bar, the picker reads `Worktree tab closed · <path>` with the same items. This picker gets the focus, so a typed letter can hide Keep worktree.

After the teardown, the toast title tells you what it did with the branch: `Deleted worktree and branch`, `Deleted worktree, kept branch: not merged`, or `Deleted worktree, kept branch`. Its second line names the steps that failed, for example `fetch failed`. When the teardown fails after the tab closed, the toast reads `Teardown failed: <message>`, and the worktree stays.

When the check finds work to lose, an error toast gives the cause, `Teardown failed: <cause>`, with at most 10 files and commits, the hard-to-rebuild files first, then `and <n> more`. The tab stays, and a second picker offers:

- Retry: runs the teardown again.
- Force delete: removes the worktree and discards its work to lose, then closes the tab. For a checkout, that work includes each stash entry and each commit that only the checkout holds, and the dim text reads `discards uncommitted work and unpushed commits`.

## Worktree segment and worktree widget

When the pane with the focus is in a worktree in the worktree root or in a managed checkout, the worktree segment shows the branch icon and the branch in the Plugin segments widget of the Tern widget bar. With `n` changed files it adds `· <n>` in the warning color, for example `⎇ feat · 2`, else the branch shows in the muted color. A detached `HEAD` shows `detached`. The count includes tracked changes, new files that git does not track and submodule changes, not ignored files. The segment changes when the plugin's list of worktrees changes, at the times that [Worktree variables](Worktree-variables.md) gives.

The worktree widget shows the same text. To add it, run `Edit widgets…` from the command palette and add `tern-worktrees/worktree`. Click the segment or the widget to open the branch picker.

## Carly exports

The plugin gives Carly the exports `create`, `list` and `remove`, which run the CLI command of the same name. For a new worktree with setup commands, the `create` export replies at most 30 s after the tab opened, when the plugin typed the commands or gave up, so `setup.typed` and `warnings` mean the same as in the CLI output. The `remove` export gets a third argument, `closeBusyTabs`: only `true` passes `--close-busy-tabs`, else a tab of the worktree that runs a program stops the export with `busy_tabs`.
