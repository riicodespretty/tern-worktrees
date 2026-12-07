# tern-worktrees

Git worktrees as [Tern](https://docs.stencil.so/tern) tabs, in three parts:

- The `tern-worktrees` Tern plugin. `cmd+shift+w` (W for worktree) opens the branch picker, and the branch you pick opens as a worktree tab. The command palette also lists the branches and pull requests of the current repository as worktree rows. When you close a worktree tab, a Tern picker offers to keep the worktree or tear it down.
- The `tern-wt` CLI, the one implementation of each git and GitHub step. The plugin runs it, and agents run it directly.
- The `tern-worktrees` agent skill, linked at `~/.agents/skills/tern-worktrees` where omp finds it, the contract that agents follow.

Each tern-managed worktree lives in the worktree root, at `<root>/<repo>/<slug>`. The slug is the branch name with each `/` changed to `-`. The worktree root is `$TERN_WT_HOME/worktrees` when you set `TERN_WT_HOME`, else the omp worktree root when omp is installed, else `~/.tern-wt/worktrees`. See [Work with omp](#work-with-omp).

## Requirements

- Tern 0.9.40 or a newer version.
- [bun](https://bun.sh). When Tern starts from the Dock, with no shell `PATH`, `tern-wt` looks for Bun at `~/.vite-plus/bin/bun`, `/opt/homebrew/bin/bun`, `~/.bun/bin/bun`, then the mise shim `~/.local/share/mise/shims/bun`.
- git 2.36 or a newer version.
- [gh](https://cli.github.com) 2.94.0 or a newer version, logged in (`gh auth login`).

## Install

```sh
tern plugin install github.com/riicodespretty/tern-worktrees
```

Each time Tern loads the plugin in a window, the plugin runs `tern-wt setup` from its installed copy: when the window starts, and when `tern plugin install` adds or updates the plugin in an open window. `setup` links `~/.local/bin/tern-wt` to the CLI and `~/.agents/skills/tern-worktrees` to the skill, the two in that copy. When it makes or changes a link, the toast `Linked tern-wt and the tern-worktrees skill` shows. When the links are correct, no toast shows. When a file or a folder that is not a symbolic link is at a link path, `setup` changes nothing, and a `Setup failed: …` toast gives the path. An earlier version linked `~/.omp/agent/skills/tern-worktrees`. When that link is there, a toast names it, and a picker offers `Remove the old skill link` and `Keep it`. Remove deletes the link and keeps the folder it points to. After Keep, the plugin does not ask again. `tern-wt setup --remove-old-skill-link` also removes the link.

Put `~/.local/bin` on your `PATH`, so that your shell and your agents find `tern-wt`.

To update the plugin, run:

```sh
tern plugin install github.com/riicodespretty/tern-worktrees --force
```

To remove the plugin, remove it from Tern, then delete the two links:

```sh
tern plugin remove tern-worktrees
rm ~/.local/bin/tern-wt ~/.agents/skills/tern-worktrees
```

## Usage

### Open a worktree tab

1. Press `cmd+shift+w`. The branch picker opens over the focused pane, for the repository of that pane. When that pane has no working directory, the plugin uses the directory of its agent, else the first known directory of a different pane in its tab. When that directory is in no repository, the picker uses the session's first repository. When the session has no repository, the repo picker opens first.
2. Type to filter. The branch picker lists `New branch…`, `From issue…`, `Other repo…`, `Refresh list`, the open pull requests, then the branches. The label of a pull request row is `#<n> <title> · <branch>`, so you can also find the row when you type part of its branch name. A branch with a worktree shows `worktree` in dim text adjacent to its name. The filter reads only the row name, not the dim text.
3. Press Enter on a branch or a pull request. To start a new branch from `origin/<default>`, press Enter on `New branch…`. Type the branch name, then press Enter. When `tern-wt` refuses the name, a toast tells you why. The prompt then opens again and shows the name that you typed. If you press Escape, or press Enter with no name, the plugin makes no branch.

The first open of the branch picker for a repository in a Tern window waits for its branches and pull requests, with a `Loading branches…` toast. When the list is ready, a `Branches loaded` toast replaces it. Each subsequent open shows the last list at once and gets a new list in the background, with a `Refreshing branches…` toast. When the new list has changes, a `Branches changed: select Refresh list` toast shows, else `Branches refreshed: no changes`. Select `Refresh list` to see a new list. When the background refresh found changes before, the picker opens again with them at once. Else the picker closes, a `Refreshing branches…` toast shows, and the picker opens again with the new list and a `Branches refreshed` or `Branches refreshed: no changes` toast. When the refresh fails, an error toast gives the cause, and the picker opens again with the last list. The filter text that you typed does not stay.

While `tern-wt` makes the worktree, a `Creating worktree <branch>…` toast shows, or `Reusing worktree <branch>…` when the branch has a worktree. When it is done, a `Created worktree` or `Reused worktree` toast replaces it. The worktree tab opens with the name of the branch, in the session of its repository, else in a new session named after the repository. When the worktree has a tab, the plugin focuses that tab. The `Created worktree` or `Reused worktree` toast shows when the tab opens, before the plugin types the setup line. When the setup line cannot run, a `Setup not run: …` toast then replaces it and stays.

When the main checkout of the repository has the branch that you picked, the plugin opens the main checkout. An `Opening main checkout…` toast shows, then an `Opened main checkout` toast replaces it. The plugin focuses the tab of the main checkout, else it opens a tab there. The plugin does not move the main checkout, and the tab of the main checkout is not a worktree tab, so its close opens no teardown picker.

Each picker, prompt and confirmation of the plugin uses the Tern picker or the Tern prompt. In a picker, a path in your home folder starts with `~`.

### Open a worktree from the command palette

In a pane of a repository or of one of its worktrees, the command palette (`cmd+shift+p`) shows the `Worktrees` group. This group has a worktree row for each branch and each open pull request:

- `<repo>: <branch>`, with ` · worktree` at the end when the branch has a worktree.
- `<repo>: #<n> <title>` for a pull request.

Press Enter on a row to open its worktree tab, as the branch picker does. The rows of a repository show only in its panes.

The rows refresh from local refs, with no network traffic. This refresh runs when a shell command or an agent turn ends in a pane of the repository, and when one of its panes gets focus. It also runs after the plugin makes or removes a worktree, for the repository of that worktree only. The fetch from `origin` and the list of open pull requests run at most one time in each Tern auto-fetch interval, the Tern setting `git.auto_fetch_minutes` (5 by default). The rows and the branch picker share one list of branches and pull requests. Each open of the branch picker fetches and lists the pull requests, and the auto-fetch interval starts again from it. Thus the pull request rows also update after an open of the branch picker. When you set `git.auto_fetch_minutes` to 0, Tern auto-fetch is off, the rows refresh from local refs only, and the pull request rows update only after an open of the branch picker.

`cmd+shift+w` also opens the branch picker. Use the branch picker to select `New branch…`, `From issue…` or `Other repo…`.

### Select a different repository

In the branch picker, select `Other repo…`. The repo picker shows:

- Each repository open in a session, in the `Open sessions` group.
- In the `GitHub` group, `Browse GitHub repos…`: the repositories of your GitHub user and organizations, grouped by owner. `tern-wt` clones the one you select to the clone root, or reuses the clone there. When GitHub lists no repository, a toast says so.
- In the `GitHub` group, `Create new GitHub repo…`, which asks for the owner, the name and the visibility (`Private` or `Public`), then makes the repository and clones it. When the name is empty, the plugin makes no repository.

The branch picker of that repository opens next.

### Relocate

A branch can have a worktree that is not in the worktree root, for example from Orca, or from `tern-wt` before you installed omp, in `~/.tern-wt/worktrees`. When you pick that branch, a picker reads `Worktree of this branch is at <path>` and offers `Relocate to <path>`. Enter relocates, and Escape keeps the worktree where it is. Relocate moves the worktree into the root.

When git refuses the move, `tern-wt` makes the worktree again in the root with plain `git worktree add`, also in omp clone mode. Four types of work to lose in the first worktree stop the rebuild: a change, a new file that git does not track, a submodule commit that is work to lose, and a file in a submodule folder that is not initialized. Then the worktree stays where it is, and a message lists that work.

The submodule check is local. A submodule commit that no remote branch holds is work to lose. It is not work to lose when `HEAD` of the main checkout records that commit, or a commit after it, for that submodule, at each depth, and the submodule folders of the main checkout and of the worktree hold the recorded commit. A release tag need not be fetched. A release tag does not count as holding a commit.

An omp-owned worktree of the branch needs no relocation: `tern-wt` opens its tab where it is.

Ignored files that are hard to rebuild, for example `.env` or `*.pem`, do not stop the rebuild: `tern-wt` copies them into the new worktree, in the submodules too, and lists them in `carried`. An ignored file is build, install or tool output when a part of its path is `node_modules`, `dist`, `build`, `coverage`, `.DS_Store`, `.cache`, `.next`, `.nuxt`, `.output`, `.turbo`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__` or `.venv`, or a segment that the `rebuildable` key of the options file lists for the repository, or its name ends with `.tsbuildinfo`. Those files stay behind. When a step after the copy fails, the error names the temporary folder that keeps the copies. A file in a submodule folder that is not initialized is also hard to rebuild, but it is not carried: it stops the rebuild.

### Close a worktree tab

When you close a worktree tab, a picker opens with the placeholder `Closing worktree tab · <path>`. It shows two items. Keep worktree is the first item, so Enter keeps the worktree:

- Keep worktree: closes the tab and keeps the worktree.
- Tear down: removes the worktree, applies the teardown policy to its branch, then closes the tab. Its dim text says what the teardown policy does with the branch, from `tern-wt config` when the picker opens. For a checkout, the dim text names the branch in the main checkout, for example `removes worktree, deletes branch in main checkout if merged`: the branch of a checkout goes with the checkout. When the options file is invalid, it has no dim text. Ignored build, install and tool output goes with the worktree. Hard-to-rebuild files stop the teardown, as uncommitted changes do: an ignored file that is hard to rebuild, and a file in a submodule folder that is not initialized. A copy goes with the worktree: a hard-to-rebuild file with the same bytes as the file at the same path in the main checkout, for example the `.env` that an omp clone copied. A changed copy stops the teardown. Tear down does not check what the tab runs.

Escape keeps the tab and the worktree. The picker has no `⌫` or `⌘⌫` keys. To select an item, type to filter the list or use the arrow keys. Then press Enter. When the picker fails to open, a toast shows the error. The tab closes, and the worktree stays.

While a teardown runs, a `Deleting worktree <branch>…` toast shows. After the teardown, the toast title tells you what the teardown did with the branch: `Deleted worktree and branch`, `Deleted worktree, kept branch: not merged`, or `Deleted worktree, kept branch`. Its second line names the steps that failed, for example `fetch failed`.

When the tab closes before the picker opens, for example from the tab bar, the picker reads `Worktree tab closed · <path>` and offers the same two items. Escape keeps the worktree. This picker gets the focus, so a key press meant for a pane goes to the picker. A typed letter can hide Keep worktree, so check the selected item before you press Enter.

When the teardown fails, for example because of uncommitted changes, a new file that git does not track, or an ignored `.env` file, an error toast gives the cause, `Teardown failed: <cause>`. For a worktree with work to lose, the cause lists the files, at most 10. The hard-to-rebuild files get the first positions in the 10. For the files that it does not show, the cause adds `and <n> more`. A second picker then shows the same `Teardown failed: <cause>` in its placeholder, for example `Teardown failed: 1 file with work to lose: ?? .setup-ran`, and offers:

- Retry: runs the teardown again.
- Force delete: removes the worktree and discards its work to lose. For a checkout, that includes each commit of its `HEAD`, branches and tags that no remote and no local branch or tag of the main checkout holds, and its stash entries. Its dim text then reads `discards uncommitted work and unpushed commits`.

Escape keeps the tab and the worktree.

### Worktree variables

A shell that starts in a worktree in the worktree root, in a managed checkout, or in a folder of one, gets three environment variables. The worktree can be tern-managed or omp-owned. The variables are:

- `TERN_WT_PATH`: the path of the worktree.
- `TERN_WT_MAIN`: the path of its main checkout.
- `TERN_WT_BRANCH`: its branch. A shell in a worktree with a detached `HEAD` does not get it.

A shell that starts in a folder that is not in the worktree root and not in a managed checkout gets none of them. The values come from the last refresh of the plugin's list of worktrees, `tern-wt list --all`. The refresh runs at these times:

- A Tern window starts.
- A pane moves into a worktree in the root, or into a checkout, that is not on the list.
- A tab or pane opens in a worktree in the root, or in a checkout, that is not on the list, for example a tab from `tern-wt create` in a shell. After the refresh, a close of that tab opens the teardown picker when the worktree is tern-managed.
- A pane gets focus in a worktree in the root, or in a checkout, that is not on the list, for example in a tab that a different Tern window opened.
- A shell command ends, an agent ends its turn, or a pane gets focus, in a worktree on the list.

A refresh from a pane or a shell command runs at most one time in 2 seconds. When the plugin makes or tears down a worktree, the list changes immediately. After a branch switch, a new shell gets the new branch after the next refresh. A shell keeps the variables it started with.

### Worktree segment and Worktree widget

When the pane with the focus is in a worktree in the worktree root or in a managed checkout, or in a folder of one, the worktree segment shows in the Plugin segments widget of the Tern widget bar. The worktree can be tern-managed or omp-owned. The segment shows the branch icon and the branch. When the worktree has `n` changed files, the segment adds `· <n>` and shows in the warning color, for example `⎇ feat · 2`. Without changed files, the segment shows the branch alone, in the muted color. A worktree with a detached `HEAD` shows `detached`.

The plugin also offers the Worktree widget, with the same text and the branch icon. Tern shows a widget only when you put it in the widget bar: run `Edit widgets…` from the command palette and add `tern-worktrees/worktree`. The segment shows only while the bar holds the Plugin segments widget.

A pane in a folder that is not in the worktree root and not in a managed checkout shows no segment, and the Worktree widget shows nothing. The count is the number of changed files that `tern-wt list --all` gives. The count includes changes to tracked files, staged or not, new files that git does not track, and submodule changes. Ignored files do not count. The segment changes when the plugin's list of worktrees changes, at the times that [Worktree variables](#worktree-variables) gives.

Click the segment or the widget to open the branch picker, as `cmd+shift+w` does.

### Start work from an issue

Select `From issue…` in the branch picker, or `New worktree from issue` in the command palette. Bind `plugin.tern-worktrees.from-issue` in Tern settings for a direct shortcut. The issue prompt starts with the clipboard text when it holds a GitHub issue URL. Paste the URL and press Enter, then edit or accept the suggested branch name in the second prompt.

For an issue in a different repository, the plugin uses an open repository session with a matching `origin`. When no checkout is available, it offers `Clone <owner>/<repo>` through the clone flow. It clones only after you select that action. A pull request URL opens the pull request worktree.

`tern-wt create --issue <url> [--repo <dir>]` makes or reuses the branch of a GitHub issue and opens its worktree tab. An issue number, `'#342'` or `342`, is an issue of the repository of `--repo`. Quote `#342` in a shell. Without a `--repo` of that repository, it uses `<cloneRoot>/<owner>/<repo>`. With no clone there, it fails with `not_cloned` and clones nothing.

The name is `fix/<n>-<words>` when the issue type is `Bug` or a label is in `issueBranch.fixLabels`, else `feat/<n>-<words>`. The words come from the title, in lowercase and without accents. The CLI drops a leading `[tag]`, issue numbers and the English words a, an, and, for, in, of, on, the, to. It keeps at most five words and 40 characters.

`create` reuses a related branch: a local or `origin` branch `fix/<n>` or `feat/<n>`, with or without words after `-`, or the branch of a managed checkout with the checkout name of that branch. A related branch with a `ternIssue` that names this issue comes first, then a related branch with no `ternIssue`. A related branch with a `ternIssue` that names a different issue, or that is not an issue reference, is not reused. When a branch that `create` does not reuse has the name, the name gets `-2`, `-3` and so on. `--branch` sets the name. `--suggest` prints the name and changes nothing. A pull request URL opens the pull request. `create` records the issue URL in the git setting `branch.<branch>.ternIssue` and writes nothing on GitHub. For a checkout, the setting is in the git folder of the checkout. A closed issue adds an `issue closed:` warning.

## Work with omp

When omp is on `PATH` and `TERN_WT_HOME` is not set, `tern-wt` shares omp's default worktree root, usually `~/.omp/wt`. It resolves the root as omp 18.8.6 does: `$OMP_WORKTREE_DIR`, else the omp setting `worktree.base`, else the `wt` folder of the omp data folder. omp removes the spaces at the two ends of each override, a leading `~` becomes the home folder, and a value that is still relative does not count. The omp data folder is `~/.omp`, or `~/$PI_CONFIG_DIR`, with `profiles/<profile>` added for the profile in `OMP_PROFILE` or `PI_PROFILE`. On Linux and macOS, `$XDG_DATA_HOME/omp` replaces it when that folder is on disk (`$XDG_DATA_HOME/omp/profiles/<profile>` for a profile). `tern-wt` reads the omp settings with `omp config list --json` run in `/`, so the config of a project does not move the root.

- A tern-managed worktree is at `<root>/<repo>/<slug>`, two levels below the root, where `<repo>` is the folder name of the main checkout.
- Each other worktree in the root is omp-owned, for example the `<n>-<hash>` folder of a pull request checkout or the folder of a `/wt` session. `list` shows omp-owned worktrees only with `--all`, `branches` marks them with `owner: "omp"`, `create` opens them where they are, and `remove` refuses them with `not_managed`.
- `create` finds an omp-owned worktree by its branch. omp checks out each pull request on the branch `pr-<n>`, so `create --pr <n>` reuses that checkout. For a pull request from the same repository, it does so when no worktree has the head branch and the git config key `branch.pr-<n>.ompPrHeadRef` that omp writes, when set, names that head branch.

When omp is on disk but `omp config list --json` fails in `/`, the worktree root is unknown, so `create`, `remove`, `list` and `branches` fail with `omp_failed` rather than use a different root. `tern-wt` uses `~/.tern-wt/worktrees` only when no omp binary is on disk.

Clone mode applies when omp is installed, also when `TERN_WT_HOME` is set: when the omp setting `worktree.clone` is true in the repository, project config included, `create` makes each new worktree with `omp worktree add`. A rebuilt relocation uses plain git. The new worktree starts as a copy-on-write clone of the main checkout, with its ignored files, for example `.env` and `node_modules`. The clone also copies the `.git` file of each submodule, and that file then points to no git folder. `create` deletes each of these files, copies the submodule git folders of the main checkout into the git folder of the new worktree, and runs `git submodule update`. Thus git works in each submodule, each submodule is at the commit that the branch records, and the files of the clone stay. A new branch gets the same upstream as with plain `git worktree add -b`. When the clone falls back to a plain checkout, the omp message shows in `warnings`. When `omp config list --json` fails in the repository, `create` uses plain git and adds a warning. omp 18.8.6 moves an invalid `.omp/config.yml` aside to `.omp/config.yml.broken-<id>` when it reads it, so that probe can change the repository.

When ovnfs makes the worktrees, clone mode does not apply: ovnfs wins. A new worktree then starts as a checkout at the start commit, with the ignored files of the main checkout. See [Work with ovnfs](#work-with-ovnfs).

`omp worktree clear` deletes each worktree in the root that omp sees as orphaned, also without `--all`. omp can see a live tern-managed worktree as orphaned, for example when git has `worktree.useRelativePaths=true` or when you moved the main checkout. Run `omp worktree clear --dry-run` first, and check its list.

## Work with ovnfs

ovnfs opens copy-on-write checkouts of a folder. When the `ovnfs` binary is on `PATH`, or `TERN_WT_OVNFS` names it, and the options file has `"checkout": "auto"`, `create` makes each new managed worktree as a checkout of the main checkout.

The checkout has the name `<repo>-<slug>` and is in the ovnfs mount folder, for example `~/checkouts/<repo>-<slug>`. The name is lowercase, and each character other than a letter, a digit, `.`, `_` and `-` becomes `-`, because ovnfs refuses those characters. Thus the branch `Feat/Upper` of `MyApp` gets the checkout `myapp-feat-upper`. Its tracked files start at the start commit, and its ignored files, for example `.env` and `node_modules`, are copies of those of the main checkout.

`create` runs `ovnfs new <main checkout> --name <repo>-<slug> --rev <commit>`. Then it runs `git switch -c <branch> origin/<default>` for a new branch, `git switch --track -c <branch> origin/<branch>` for a branch only on `origin`, or `git switch <branch>` for a local branch. For a pull request from a fork, it runs `gh pr checkout <n> --branch pr-<n>` in the checkout. When that step fails, `create` removes the checkout with `ovnfs rm --force <name>`. When that removal fails too, `create` gives the error of the step with the ovnfs message added, and the checkout stays.

`create` writes no branch, no commit and no file into the main checkout. While the checkout is open, ovnfs adds the git remote `ovnfs/<name>` to the main checkout.

`create` gives `kind: "checkout"` and `owner: "tern"` for a managed checkout. It reuses the managed checkout that is on the branch you ask for. A branch that a linked worktree or the main checkout holds still opens there, and Relocate makes a linked worktree. `tern-wt` does not change omp-owned worktrees: an omp-owned worktree of the branch still opens where it is, with no checkout.

A managed checkout has the name `<repo>-<slug>`, and ovnfs opened it on the main checkout. `create` reuses only a managed checkout. A checkout that an agent or omp opened is not managed. When a checkout of a different folder or of a different branch has the name, `create` gives `path_conflict`. `list` and `branches` show the managed checkouts and no other checkout, and `remove` refuses each other checkout with `not_managed`.

When ovnfs checkouts are on and `ovnfs ls` fails, `list`, `branches` and `resolve` fail with `ovnfs_failed` rather than hide the managed checkouts. When only `ovnfs status` fails, `list` still answers: its `checkoutRoot` is the folder of the first checkout, or null with no checkout, and it adds the warning `ovnfs status failed: <message>`. For a folder in a checkout, `resolve`, `branches --repo`, `list --repo` and the session of a new worktree tab use the folder that the checkout was opened on.

When ovnfs fails, `create` gives `ovnfs_failed` with the ovnfs message and makes no linked worktree as a fallback. To make linked worktrees, set `"checkout": "linked"`. Then no command starts an ovnfs process. A checkout that `tern-wt` made before stays on disk, `create` does not reuse it, `list` and `branches` do not show it, and `remove` refuses it with `not_managed`. Set `"checkout": "auto"` again to reuse it, list it or tear it down.

Commits stay in the checkout until you push them. A stash entry and a tag also stay only in the checkout. Tear down stops with `dirty_worktree` for each commit of the `HEAD`, the branches and the tags of the checkout that no remote and no local branch or tag of the main checkout holds, shown as `unpushed <commit>`, and for each stash entry of the checkout, shown as `stash <commit>`. Push the work first, or select Force delete.

A teardown runs `ovnfs rm --force <name>` after its own check, then closes the tabs, then applies the teardown policy. The policy deletes the local branch of that name in the main checkout only when the main checkout has that branch and the last commit of the checkout contains its tip. Else the branch stays, with the warning `branch <branch> not deleted: the main checkout has commits on it that the checkout does not hold`. When the main checkout has no branch of that name, the branch went with the checkout. With `worktree+branch`, that delete runs also when the branch holds a commit that no other ref holds. `tern-wt` writes nothing else to the main checkout, also with Force delete. `ovnfs rm` removes its own `ovnfs/<name>` remote from the main checkout.

Agents use `ovnfs new` directly for a temporary copy with no tab. `tern-wt` does not list or remove that copy.

## Options file

The options file is `config.json` in the first of these folders:

1. `$TERN_PLUGIN_DATA`, when you set it.
2. `$TERN_CONFIG_DIR/plugin-data/tern-worktrees`, when you set `TERN_CONFIG_DIR`.
3. `~/Library/Application Support/Tern/plugin-data/tern-worktrees` on macOS, and `${XDG_STATE_HOME:-~/.local/state}/tern/plugin-data/tern-worktrees` on other systems.

Each key in the file replaces its default:

| Key                     | Default                                  | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `checkout`              | `"auto"`                                 | `"auto"` makes each new managed worktree as an ovnfs checkout when the `ovnfs` binary is found. `"linked"` makes linked worktrees, and each command then starts no ovnfs process.                                                                                                                                                                                                                                                                                                    |
| `teardown`              | `"worktree+merged-branch"`               | The teardown policy. `"worktree"` keeps the branch. `"worktree+merged-branch"` deletes the branch when it is merged. `"worktree+branch"` deletes the branch.                                                                                                                                                                                                                                                                                                                         |
| `cloneRoot`             | `"~/Developer"`                          | The clone root, an absolute path or a path that starts with `~`. `tern-wt` clones a GitHub repository to `<cloneRoot>/<owner>/<name>`.                                                                                                                                                                                                                                                                                                                                               |
| `hotkeys.new`           | `["cmd+shift+w"]`                        | The Tern key chords that open the branch picker. A change applies after `tern plugin reload`.                                                                                                                                                                                                                                                                                                                                                                                        |
| `issueBranch.fixLabels` | `["bug", "fix", "regression", "hotfix"]` | The labels that give an issue branch the `fix/` prefix. Uppercase and lowercase letters are the same.                                                                                                                                                                                                                                                                                                                                                                                |
| `setup`                 | `{}`                                     | The setup commands of each repository: its name with owner maps to a list of shell commands without line breaks. Uppercase and lowercase letters in the name are the same. An empty list runs nothing.                                                                                                                                                                                                                                                                               |
| `rebuildable`           | `{}`                                     | More path segments of ignored build, install or tool output for each repository: its name with owner maps to a list of segments. An ignored file with one of them in its path goes with the worktree at teardown, and Relocate does not carry it. A broad segment, for example `src`, makes teardown delete each ignored file below it, also `src/secret.pem`. A segment is not empty, has no `/`, and is not `.` or `..`. Uppercase and lowercase letters in the name are the same. |

A branch is merged when it is an ancestor of `origin/<default>`, or when its tip is the head commit of a merged pull request or an ancestor of that commit. For a checkout, the test uses the HEAD commit of the checkout and fetches in the checkout, not in the main checkout.

For a new worktree only, `tern-wt` types the commands of its repository into the new worktree tab as one line, with `&&` between them. The name with owner comes from the GitHub URL of `origin`, so a repository without a GitHub origin gets no setup commands. `tern-wt` waits a maximum of 30 s for the shell prompt of the tab before it types the line. When the tab was open before, no tab opens, the tab holds no new shell or no prompt shows, the commands do not run. A toast or a `create` warning shows why.

`tern-wt` picks the `rebuildable` segments of a repository by the same GitHub URL, so a repository without a GitHub origin gets only the built-in list.

```json
{
  "teardown": "worktree",
  "cloneRoot": "~/src",
  "hotkeys": { "new": ["cmd+shift+w", "ctrl+b>w"] },
  "setup": { "virtusize/aoyama": ["npm ci", "npm run build"] },
  "rebuildable": { "virtusize/aoyama": ["test-results"] }
}
```

An invalid file, an unknown key or an incorrect value makes each `tern-wt` command fail with `config_invalid`.

### Bind `cmd+shift+w` in Tern settings

A Tern key preset or a different plugin can bind the chord first. When `cmd+shift+w` opens no picker, add the binding to the Tern `settings.json`:

```json
{
  "keybinds": { "cmd+shift+w": "plugin.tern-worktrees.new" }
}
```

## The `tern-wt` CLI and the agent skill

[`skills/tern-worktrees/SKILL.md`](skills/tern-worktrees/SKILL.md) is the reference for each command: its arguments, its output fields, the next step for each error code, and the rules agents follow for teardown. The commands:

- `create`: makes or reuses the tern-managed worktree of a branch, an issue or a pull request, or reuses its omp-owned worktree or the main checkout, and opens its tab. Its `owner` field is `tern`, `omp` or `main`. Its `kind` field is `linked` for a linked worktree, `checkout` for a checkout and null for the main checkout. For a new worktree, its `setup` field holds the setup commands. `create` types them into the tab that it opened. In a main checkout that keeps its git folder elsewhere, for example after `git clone --separate-git-dir`, `create` opens the branch of the main checkout. It refuses a new or relocated linked worktree there with `not_managed`: git keeps no path from such a worktree back to the main checkout, so `list` and `remove` could not find it.
- `remove`: tears down a tern-managed worktree as the teardown policy says, and closes its tabs. A checkout goes with `ovnfs rm`, after a check of the commits and the stash entries that only the checkout holds. Before it removes anything, it reads what each terminal pane in the worktree runs. A pane that runs a program other than its idle shell, for example an agent or a build, stops it with `busy_tabs`, also with `--force`. A job that an idle shell runs in the background, for example `npm run dev &`, stops it too. `--close-busy-tabs` closes such panes, after the user agrees. A prompt theme that starts a helper process, for example `gitstatusd`, makes an idle shell read busy, and `--close-busy-tabs` then passes it. The pane that runs this `tern-wt remove` is idle only when it is a shell that runs this `tern-wt remove` and nothing else. An agent that runs `remove` in its own pane thus gets `busy_tabs`. In each mode, `remove` keeps its own pane open and gives a warning for it.
- `list`: lists the tern-managed worktrees: the linked worktrees and, when ovnfs checkouts are on, the managed checkouts. Each comes with its `kind` (`linked` or `checkout`), its `owner` and its number of `changed` files, and `checkoutRoot` gives the folder that holds the checkouts. `--all` adds the omp-owned worktrees. When git cannot count the changes of a worktree, for example because a submodule has a broken `.git` file, `list` still shows that worktree and adds a warning.
- `branches`: lists the branches, the open pull requests and the worktrees of a repository, with the type and owner of each worktree and `main` true for the main checkout. A managed checkout has `kind: "checkout"`, and its branch is in `branches` also when the main checkout and `origin` do not have it. `--offline` reads only local refs, with no fetch and no pull requests.
- `resolve`: gives the repository root, name, owner and GitHub `origin` (`<owner>/<name>` in lowercase, or null) of each directory, also for a directory given as `~/…`. For a directory in an ovnfs checkout, the root is the main checkout of the repository of the folder the checkout was opened on. With `"checkout": "linked"`, a checkout is a repository of its own. A main checkout that keeps its git folder elsewhere is a repository. A submodule folder, a bare repository and a linked worktree of such a main checkout give `root: null`.
- `issue-ref`: reads one issue or pull request reference, with no git and no network.
- `repos`: lists the GitHub repositories of your user and organizations.
- `clone`: clones a GitHub repository to the clone root.
- `new-repo`: makes a GitHub repository, then clones it.
- `config`: prints the options file with each default filled in.
- `setup`: links `~/.local/bin/tern-wt` and the skill to the package that it runs from. The plugin runs it each time it loads in a Tern window.

Each command prints one JSON object. `tern-wt --help` lists the commands and `tern-wt <command> --help` gives the arguments of one, as plain text with exit 0. On failure it exits 1 with one of these error codes: `bad_args`, `config_invalid`, `not_a_repo`, `not_cloned`, `not_managed`, `path_conflict`, `worktree_exists_elsewhere`, `dirty_worktree`, `busy_tabs`, `git_failed`, `gh_failed`, `omp_failed`, `ovnfs_failed`, `tern_failed`.

The plugin also gives Carly the exports `create`, `list` and `remove`, which run the CLI commands of the same names. For a new worktree with setup commands, the `create` export replies when the plugin typed them into the tab or gave up, at most 30 s after the tab opened, so `setup.typed` and `warnings` mean what they mean in the CLI output.

The `remove` export gets a third argument, `closeBusyTabs`: only `true` passes `--close-busy-tabs`.

## Design and glossary

[`docs/`](docs/README.md) holds the design and the glossary. CI publishes it to the [wiki](https://github.com/riicodespretty/tern-worktrees/wiki).

## License

MIT, in [`LICENSE`](LICENSE).
