# tern-worktrees

`tern-worktrees` shows git worktrees as Tern tabs. This page explains how the plugin and the CLI work and why. The other pages are:

- The [README](https://github.com/riicodespretty/tern-worktrees/blob/main/README.md) explains how to install the plugin.
- The user pages are [Usage](Usage.md), [Worktree variables](Worktree-variables.md), [Work with omp and ovnfs](Work-with-omp-and-ovnfs.md) and the [Options file](Options-file.md).
- The [agent skill](https://github.com/riicodespretty/tern-worktrees/blob/main/skills/tern-worktrees/SKILL.md) is the reference for every command, its result fields and its error codes.
- The [decisions](decisions.md) explain the reason for each design decision.
- The [facts](ovnfs-facts.md) record what ovnfs, Tern, omp, git and gh printed.
- The [glossary](GLOSSARY.md) defines the terms.
- [CONTRIBUTING.md](https://github.com/riicodespretty/tern-worktrees/blob/main/CONTRIBUTING.md) explains how to change the code.

## Why worktrees move from Orca to Tern

Before this plugin, Orca created the worktrees and showed them in its own app, so every worktree was in two apps with two lists of open work. With this plugin, Tern opens each worktree as a tab in the session of its repository, and closing the tab asks whether to tear the worktree down. Agents use the same `tern-wt` CLI, so a worktree that an agent creates is a tab that the user sees.

A branch can still have an Orca worktree. When the user picks that branch, the plugin offers to relocate the worktree into the worktree root. After a relocation, Orca shows the previous path as missing. The plugin does not change the Orca data.

## Architecture

- `tern-wt`, a Bun and TypeScript CLI in `src/`, is the single implementation of every git, gh and path rule. It has one folder for each domain and `src/commands/<name>/` for each command. It uses only `node:` built-in modules, so Bun runs it from source.
- The window half of the plugin is `window.luau` and the modules of `lib/`. It opens the native pickers and prompts of Tern, turns each answer into a CLI call, and keeps each worktree tab matched to its worktree. It also keeps the worktree rows, the worktree index, the worktree segment and the worktree widget current, and types the setup commands into a new worktree tab.
- The host half, `host.luau`, contains only the spawn filter, which adds the worktree variables to a new shell.

The agent skill and the Carly exports let agents use the same CLI, so the user and the agents get the same behavior.

### The CLI

#### Output and plans

Every command prints one JSON line, and every failure has an error code. The window half uses the code to select its next step: for example, `worktree_exists_elsewhere` opens the Relocate picker. Help prints plain text and exits with 0 before the CLI reads the options file. The command table in `src/cli/usage.ts` defines the dispatch, the help text and the headings of the skill.

`create` and `remove` first read their facts, all at the same time. Then a pure function builds the plan, and `runPlan` runs its steps. Each step can have an undo, and the plan can have a fallback: a claim of a pool worktree falls back to `git worktree add`, and a move to the trash folder falls back to `git worktree remove`. The other commands do not build a plan. The commands that only read data collect it first, then shape the output. At most 8 child processes run at the same time, and `list`, `repos` and `resolve` keep the order of their input.

#### The serve process

`tern-wt serve` reads one request `{"id", "argv", "input"}` from each line of its standard input, runs the requests at the same time through `main`, and writes one line `{"id", "code", "stdout", "stderr"}` for each. The window half keeps one `serve` child running, so a call does not wait for Bun to start. The child can end in these ways:

- When the child exits, every call that is still waiting for it reruns as a process of its own, and the next call starts a new child.
- A call with no answer after 120 s fails. If its child is the current one, the window half closes the standard input of that child, and the next call starts a new child. The old child answers its other waiting calls, then ends.
- At `unload`, the window half closes the standard input of the child instead of killing it, so a request in flight finishes.
- If requests are still running 125 s after the end of its input, the child ends the processes that they wait for and exits. This limit is 5 s longer than the call timeout, so every call that waits for the child has already failed by then.

#### Branch and checkout lists

`branches` lists the local branches, the branches on `origin`, and the branch of any managed checkout that is not one of them. It lists each branch once, newest commit first. `branches --offline` reads only local refs: it does not fetch, list pull requests or ask GitHub for the default branch. The worktree rows use it, so most of their refreshes do not use the network.

`list`, `branches` and `resolve` call `ovnfs ls --json` once and filter the list in the process. For a folder in a checkout, they use the folder that ovnfs opened the checkout on, because git does not report the main checkout for a folder in a checkout. When `ovnfs ls` fails, the three commands fail with `ovnfs_failed`. They do not leave the checkouts out, because a `list` answer without checkout rows would replace the whole worktree index, and the tabs of the checkouts would lose their teardown picker. `list` reads `checkoutRoot` from `ovnfs status --json`, which prints the mount folder even before the first checkout.

#### How the CLI finds the main checkout

`checkoutAt` in `src/git/layout/layout.ts` compares the path that git prints with the real path of a folder, because git resolves symbolic links. `repoRoot` and `checkoutAt` read the layout with one `git rev-parse`, then apply the four rules of `mainCheckoutOf`, in this order:

1. A bare repository has no main checkout. The same is true for a bare repository named `.git` and for the folder that contains it.
2. A `.git` folder in the top folder is the usual layout, and it costs one git call.
3. For a linked worktree, or a folder in a git folder, the name of the common git folder determines the main checkout.
4. A submodule folder, which `--show-superproject-working-tree` detects, is not a repository, so its panes do not become repositories in the window.

A check for the name `.git` alone would miss a main checkout that keeps its git folder elsewhere (`git clone --separate-git-dir`). `create` refuses to create a linked worktree of such a main checkout and fails with `not_managed`, because git does not record a path from that worktree back to the main checkout. An ovnfs checkout keeps its git folder in the state folder of ovnfs (fact `ovnfs-layout`), so with `"checkout": "linked"` a folder in a checkout is a repository of its own.

### The links of the CLI and the skill

Tern does not have an install hook, and `tern plugin install` only copies the package into the plugin folder. The window half therefore runs `tern-wt setup` from the plugin folder at every load. A load has a budget of 50 ms, and Tern disables a plugin that exceeds it. For this reason, the load itself does not start a process: it starts a 0 ms timer that runs `setup`. `setup` links `~/.local/bin/tern-wt` and `~/.agents/skills/tern-worktrees` to the real path of the package that it runs from.

Because `setup` runs at every load, a second run changes nothing and does not show a toast. It checks both links and their parent folders before it changes anything, so a `path_conflict` leaves the machine as it was. When two windows start together and the other run has already created the link with the same target, `setup` reports `kept`. `setup` writes only in `~/.local/bin` and `~/.agents`, so it does not cause Tern to reload a linked plugin.

omp reads `~/.omp/agent/skills` and `~/.agents/skills`. When the two copies of a skill are different, omp loads the second one as `agents/tern-worktrees` and warns about it (omp 19.4.8). To prevent this, `setup` reports the link of earlier versions at `~/.omp/agent/skills/tern-worktrees` as `oldSkillLink`, and the window half opens a picker with `Remove the old skill link` and `Keep it`. `Keep it` writes the link path to the `keptOldSkillLink` key of `tern.kv`, so later loads do not repeat the question.

### omp

#### The worktree root

[Work with omp and ovnfs](Work-with-omp-and-ovnfs.md) describes the rules of the worktree root and of clone mode. `src/omp/omp.ts` is the only module that runs omp. The root comes from `omp config list --json` run in `/`, so the settings of a project cannot move it. When that run fails, the commands that need the root fail with `omp_failed`. They do not use a fallback root, because it could put new worktrees where omp does not see them, hide the managed worktrees from `list` and `remove`, and relocate an omp-owned worktree.

#### A branch in the main checkout

When the main checkout is on the branch, `create` opens the main checkout where it is, with `owner: "main"`. git cannot move the main working tree. Moving the branch into a new worktree would first change the `HEAD` of the main checkout, and the user did not ask for that change.

#### Clone mode

In clone mode, omp does not set an upstream. For a new branch, `create` therefore first runs `git branch`, which applies `branch.autoSetupMerge` as `git worktree add -b` does. The teardown skips an ignored file when the file at the same path in the main checkout has the same bytes. It compares sizes first, then the bytes in fixed-size chunks, so a large artifact does not load into memory. A rebuilt relocation uses plain `git worktree add`, because it copies the ignored files of the first worktree.

#### Submodules in a clone

The clone copies the `.git` file of each submodule, but in a linked worktree the relative path in that file does not lead to a git folder. `create` therefore repairs the submodules in this order:

1. It reads the submodule paths from the `.gitmodules` files.
2. It copies `.git/modules` of the main checkout into the git folder of the worktree, copy-on-write where the file system supports it.
3. Only after that copy, it deletes the broken `.git` files.
4. It runs `git submodule update --init --recursive`, which writes a correct `.git` file for each submodule and keeps the files of the clone.

When the copy fails, `create` keeps the `.git` files and adds the warning `submodule repair failed: <error>`. Without a `.gitmodules` file, the repair does not start a process.

### ovnfs checkouts

#### Create a checkout

For a new checkout, `create` resolves the start commit in the main checkout and runs `ovnfs new <main> --name <repo>-<slug> --rev <commit>`. ovnfs 0.13.1 refuses a name with a character that is not in `[a-z0-9._-]`, so `checkoutName` converts the name to lowercase and replaces each such character with `-`. Then `git switch` with the start point runs in the checkout. As a result, `branch.autoSetupMerge` sets the same upstream as with `git worktree add -b`, and the `post-checkout` hook of the repository runs. A checkout opened with `--rev` has empty submodule folders (fact `ovnfs-submodules`), so `create` runs `git submodule update --init --recursive` in it.

#### Left checkouts and the lock

When `git switch` or `gh pr checkout` fails, `create` removes the checkout with `ovnfs rm --force`. If that removal fails too, the checkout stays with a detached `HEAD`, and the next `create` of the branch finishes it. The skill describes the messages and the rules for this left checkout and its lock.

The lock file contains the process id and the start time (`ps -o lstart=`) of its `create`. `create` writes that text to a file of its own, then links the lock file to it. This way, a reader never sees a partial lock, and the link fails while a lock is on disk. A lock is stale when no process has its id, or when the process with that id has a different start time. The next `create` moves a stale lock aside once and removes it only when it still contains the text that `create` read.

One race remains. It requires a lock that a stopped `create` left and three `create` runs of one branch at the same time. The move can take away the live lock of a second `create` that replaced the stale lock a moment before. If a third `create` links its lock in that moment, the second and the third `create` both hold the checkout.

#### Refs of a left checkout

A checkout has the refs from the time when ovnfs opened it, so they can be old when `create` finishes a left checkout. `create` first runs the guard of work to lose, which fetches `origin` in the git folder of the checkout. Then it copies the start ref of the main checkout into the checkout with `git fetch`:

- A local branch of the checkout moves to the commit of the main checkout even when that is not a fast-forward, because the guard has already refused a checkout with commits of its own.
- A remote-tracking ref moves to the commit of the main checkout when the main checkout has the commit of that ref, or when the fetch of the guard wrote the ref.
- Every other remote-tracking ref moves only by a fast-forward, so git refuses to overwrite a commit that the main checkout does not have.

#### Commits that exist only in a checkout

`remove` looks up a checkout only for a path that is not in the worktree root, so a broken ovnfs does not stop the teardown of a linked worktree. A checkout has a git folder of its own, so its commits, its tags and its stash entries stay only in the checkout until a push, and `ovnfs rm` deletes them. The guard reads the remote-tracking tips, fetches `origin` in the checkout, and passes the tips that it read before the fetch to `git rev-list --stdin`. Two reads of the main checkout then drop every commit that the main checkout has:

- `git cat-file --batch-check` reads the commits from its standard input, so a long list does not lengthen the command line.
- `git rev-list --glob=refs/remotes/ovnfs --not --exclude=refs/remotes/ovnfs/* --all` lists the commits that only the `ovnfs/` remotes contain. The guard does not count these commits as safe in the main checkout, because `ovnfs rm` removes those remotes.

A check of the refs of the main checkout cannot replace the object read, because the checkout starts with the stash entries and the branches of the main checkout, and those then move.

#### The merge check

The merge check of a checkout runs in the checkout before `ovnfs rm`, so its fetch runs there too. The policy deletes the local branch of the main checkout only when the `HEAD` of the checkout contains its tip, and only while that branch still points at the tested tip. `git branch -D` also removes the `branch.<branch>.*` settings, and git refuses to delete a branch that a worktree, a paused `git rebase` or a `git bisect` is using. `ovnfs rm` removes its own `ovnfs/<name>` remote (fact `rm-force-folder`).

#### Ignored files and nested repositories

The guard lists ignored files with `git ls-files -z --others --ignored --exclude-standard --directory`, so git returns an ignored folder as one entry and does not read `node_modules`. `ignoredEntries` drops every entry with a segment of the built-in or the `rebuildable` list and reads the other folder entries. It returns a nested repository, or a folder that it cannot read, as one entry. git before 2.32 misses the ignored files in a folder that is not ignored.

When teardown drops a new dot file, the guard also examines every folder that contains a new file. It looks for a `.git` entry, or for `HEAD`, `objects` and `refs`, because git lists the files of some nested repositories one by one. `dirtyFiles` hides the new files of a submodule from the status of its parent, because the guard reads the status of each submodule too. The submodule check uses `git ls-tree --format`, so the CLI requires git 2.36.

### Linked worktrees: the pool, the fetch and the trash folder

#### The fetch

`create --branch` fetches `origin` only when `FETCH_HEAD` is missing, empty, older than 120 s, or from a different URL. The comparison ignores the user part of the `origin` URL, because git removes that part when it writes `FETCH_HEAD` (`transport_anonymize_url`). The branch picker runs an online `branches` just before a pick, so a pick from the plugin does not repeat the fetch. `--pr` and `--issue` always fetch, so `create` sees a branch that a teammate pushed a minute before.

#### The pool worktree

The pool worktree `<worktree root>/.pool/<repo>` is a detached worktree at `origin/HEAD`. `create` claims it with `git worktree move` and switches it to the branch. When the pool worktree is at the start commit, `create` creates the branch with `git branch`, checks with `git diff-tree --quiet` that the trees are the same, and points `HEAD` at the branch, so no file changes. Otherwise it runs `git switch`. If a step fails, `create` removes the claimed folder and runs `git worktree add`. Then a background `tern-wt warm` creates the next pool worktree. The window half also starts `warm` when the branch picker of a repository opens.

#### The trash folder

`remove` of a linked worktree without `--force` detaches its `HEAD` at the tip and moves it to `<worktree root>/.trash/<uuid>`. Then it repeats the check of the work and of `HEAD`, because git moves a worktree even when it has changes:

- When the second check finds a new commit, `remove` first moves the branch to that commit. For any difference, it then locks the entry, moves it back and unlocks it at the restored path. For work to lose, it then returns the same refusal as the first check. If the only difference is a new commit, `remove` removes the restored worktree and keeps the branch.
- When the move back fails, or a new file or folder is already at the path of the worktree, the entry stays in `.trash`, locked, and one `git_failed` message names it.

A background run then runs `git worktree remove` for its own entry and for every entry that moved to `.trash` 60 s or more before, which also clears what a stopped run left. git refuses to remove a worktree with a new file. The run therefore passes one `--force` for its own entry when the check after the move found a new dot file that does not count. It does not pass `--force` for any other entry.

The worktree list reader in `src/git/worktrees/worktrees.ts` hides `.pool` and the UUID entries of `.trash` from every caller.

### Issue branches

`create --issue` reads the issue with `gh issue view --json number,title,labels,issueType,state`, which requires gh 2.94.0. `create` selects the branch after the fetch, and `--suggest` does not fetch. `create` reads the `ternIssue` of a related branch from the git config. For a branch of a checkout, it reads the config of that checkout. It writes `ternIssue` with `git -C <worktree> config`. For a linked worktree, that is the config of the main checkout. A checkout has a config file of its own (fact `ternissue-config-isolation`), so `ovnfs rm` deletes the setting with the checkout. The `issue-ref` command parses references, so the window half does not need a copy of the parser in Luau.

## The plugin

### Worktree rows

With `tern.command`, the window half registers one command in the `Worktrees` group for every branch and every open pull request of every repository that a pane shows. A row runs `tern-wt create`, as the branch picker does. Its `available` hook only reads tables, so the row shows when the `cwd` of the active pane belongs to its repository. When a branch disappears, its command stays registered, and `available` hides it.

The rows have two types of refresh:

- A local refresh runs `branches --offline` and keeps the pull request rows of the last network refresh.
- A network refresh runs `branches`. A trigger starts one when the last network refresh of that repository is older than the Tern setting `git.auto_fetch_minutes`, which the window half reads at each trigger. When the setting is 0, triggers never start one. A press of the hotkey counts as a network refresh.

These events trigger a refresh:

- The window starts.
- A pane is focused.
- The `cwd` of the active pane changes.
- Tern sends a `command_finished` or `agent_finished` event.
- The plugin or the Carly exports create or remove a worktree. This refreshes only the repository of that worktree.

### Native pickers and prompts

#### Dialogs of Tern

Every picker and prompt is a native dialog of Tern: `cx:pick` for a list and `cx:prompt` for a line of text. Release 0.1.0 showed its own dialog in a floating block. That failed for a pane with an id generation of more than `0xfff`: Tern passed an incorrect id to the plugin, so the float failed and the dialog split the pane. The native pickers work from such a pane. The window half calls `tern.chrome.widget` and listens to `agent_finished`, so it requires Tern 0.9.40.

`choose` and `prompt_text` in `lib/ui.luau` wrap the two. When a callback does not receive a `cx`, it returns immediately. When it receives an error, it shows `Picker failed` or `Prompt failed`. A picker then passes the error to the next step, and a prompt ends the flow. Escape returns nil, and the plugin treats an empty prompt as Escape. Tern keeps the state of an open dialog, so the plugin does not record it.

#### Filter text and keys

`cx:pick` filters on the label only, not on the dim text. For this reason, a pull request item has its branch in its label, `#<n> <title> · <branch>`, while the `worktree` text of a branch is dim text. `cx:prompt` does not check the text while the user types, so the CLI checks a new branch name on Enter, and on `bad_args` the prompt reopens with the typed name. The native picker does not support keys for a single item, so Tear down does not have a `⌫` key. A native picker takes the keyboard focus, so a key that the user types for a pane goes to the picker.

#### The issue prompt

`From issue…` reads the clipboard with `pbpaste`, a macOS command. The clipboard text fills the prompt only when it is an issue URL of 200 bytes or less on one line. The window half passes the clipboard text and the prompt text to `issue-ref --stdin` on standard input, so `ps` does not show them on a command line. The picker filter cannot catch a pasted URL, so the issue entry is a prompt, followed by a second prompt with the suggested branch name. For an issue of a different repository, the plugin uses an open session with a matching `origin`. If no session matches and the repository is not cloned, it offers `Clone <owner>/<repo>`. The CLI does not clone anything on its own: the `not_cloned` error contains the clone `path` and the `repo`.

### Pickers and sessions

#### The repository of the picker

When the hotkey runs, the window half sends the folder of every pane to `resolve`, which returns the repository root of each folder. The branch picker opens for the repository of the focused pane. For a pane with no folder, the window half uses the `cwd` of its agent from `cx.agents:list()`, or the first known folder of a different pane in its tab. If the folder is not in a repository, it uses the root of the first pane of the session that is in one. A session with no repository opens the repo picker. When `resolve` fails, the picker still opens. When the user presses the hotkey a second time before a picker opens, the newest press wins.

#### The session of a new tab

A new worktree tab opens in the repository session, or in a new session. The window half looks at every pane in every tab of a session, and selects in this order:

1. A session with a pane in the main checkout of the repository. A folder of a linked worktree in the index does not count, even when it is in the folder of the main checkout.
2. A session with the name of the repository, the folder name of its root.
3. A session with a pane in the repository, for example in a linked worktree.

On a tie, the tab opens in the oldest session (the lowest id). When `create` answers, the window half first uses the worktree index to fill in the root of every pane folder that it does not know. It sends only the folders that are still unknown to `resolve`. If no folder is left, the tab opens without a second CLI call. Because of this lookup, the tab can open in a session that opened after the window started, and the window half does not create a second session.

#### Parked panes

A parked pane does not have a tab. In a worktree, it counts as a pane of a different tab, so parking a pane does not open a picker, even when that closes the last tab of the worktree.

When the user opens a worktree with only parked panes, the window half calls `unpark` on the first one and moves it into a new tab of the repository session, with the name of the branch. Three cases are different:

- When that session has no tab, the window half opens a tab, puts the pane into it and closes the shell of that tab.
- When no session exists, it creates one first.
- When a move fails, it parks the pane again and opens a new tab.

When every pane of a session is parked, the window half remembers the repository of that session. A reload of the plugin clears that record, so the window half can then create a second session.

### The branch picker cache

#### Cached answers and toasts

`branches` fetches `origin`, lists the open pull requests and asks GitHub for the default branch. On one real repository this took 9.6 s, compared with 0.1 s for `branches --offline`. The window half therefore keeps the last online answer of each repository root in the branch picker cache, which the worktree rows share. The first open in a window waits for an online answer with the toast `Loading branches…`, then `Branches loaded`. Every later open shows the cache immediately and runs `branches` in the background with `Refreshing branches…`.

When that run ends, the window half compares the items of the two answers (ids, labels, dim text and groups) and shows a toast: `Branches changed: select Refresh list` or `Branches refreshed: no changes`. Tern does not have a call that closes a toast, so each new toast replaces the last one. Each toast has its text in the title, because Tern cuts the second line short.

#### Refresh list

`cx:pick` receives its items when it opens, so `Refresh list` closes the picker and reopens it. When the items of the cache are different from the shown items, the picker reopens with the cache, and `Refresh list` does not run `branches`. Otherwise it joins an online run in flight, or requests one. If that run fails, the toast `Branch refresh failed: <cause>` shows and the picker reopens with the cache.

#### One run at a time

Each repository root has at most one `branches` run at a time, for the cache and the rows together. A request during a run queues one more run, which is online when one of the requests is online. The exception is a press that waits for an online answer: it joins an online run in flight. When the pull request list fails, `branches` still succeeds with `prsFailed: true`, and the cache keeps its pull requests. Tern can call the callback of a process without a `cx`, so a run with no answer after 120 s, the timeout of every CLI call, counts as lost: the next trigger starts a new run, and a late answer is ignored. The worktree index has the same time limit for `list --all`.

#### Where the cache is stored

After a create or a teardown, the cache of its repository refreshes as a background trigger of the rows, without a toast. The cache is in the memory of the window, not in `tern.kv`, so a reload waits for `branches` once. A cache in `tern.kv` would need a shape check and a merge with the other windows, and could show the answer of a window that closed days before.

### Close interception

#### Which tabs are worktree tabs

A tab is a worktree tab when one of its panes is in a managed worktree: the longest index path that contains the folder of the pane has the owner `tern`. The window half reads the owner only from the index, which `list --all` and `create` fill, and does not read any `.git` file. It updates its map of worktree tabs when a tab or pane opens, when a folder changes, when a pane is focused, and after each `list --all` answer. Tern does not fire an event for a tab from the daemon (a restored tab, or a tab of a different window), so such a tab is not in the map until the next of these updates, for example when a pane is focused. A pane in a folder of the worktree root or the checkout root with no index entry requests a `list --all`.

The window half keeps the last `root` and `checkoutRoot` of a `list --all` answer in `tern.kv`, because at load it cannot wait for the CLI. Only the CLI decides where the root is, so the Luau code never reads `TERN_WT_HOME`.

#### The close pickers

The `close_tab` and `close_pane` overrides catch the close keys before the tab closes, with the picker `Closing worktree tab · <path>`: Keep worktree, then Tear down. Escape keeps the tab and the worktree, and a picker error counts as Keep worktree. The `tab_closed` event catches every other close, with the picker `Worktree tab closed · <path>`. For a tab with panes in two worktrees, one picker opens for each worktree. A tab that shares its worktree with a different open tab closes without a picker, and `tern close <block>` on the last pane of a tab does not show a picker (Tern 0.8.0).

Before the first picker of a close, the window half reads the options file. It runs `tern-wt config` only when the text changed since the last run. The Tear down detail shows the teardown policy, with the checkout text of `CHECKOUT_POLICY` for a `kind` `checkout`. When `config` fails, Tear down does not show a detail.

#### Tear down from the picker

Tear down first runs `remove <path> --keep-tab --dry-run`:

- When the dry run passes, the tab closes immediately, and the real `remove --keep-tab` runs behind it. When it ends, the toast of the teardown shows its result. If the real run fails, the window half shows only `Teardown failed: <message>`, and the worktree stays, at its path or in the trash folder.
- When the dry run refuses, the window half shows `Teardown failed: <cause>` and a picker with Retry and Force delete. For work to lose, the cause lists at most 10 entries, then `and <n> more`. The hard-to-rebuild files have priority in that limit, but the cause shows them after the other entries.

For Force delete, `remove --force` runs first and the tab closes after it, as in release 0.4.3. `Deleting worktree <branch>…` shows while a `remove` runs.

#### Idle and busy blocks

`tern-wt remove` without `--keep-tab` reads every terminal block of the worktree with `tern process <block> --json`, including parked panes. A shell at its prompt is idle when `pgrep -l -P <pid>` does not find a child process. A background job therefore keeps the block busy, and so does a prompt helper, for example `gitstatusd`. The block of `$TERN_PANE` is idle when its foreground process is this `tern-wt remove`, and `remove` keeps it open, because closing it would stop the run. In Tern 0.9.40, a block that is not a terminal has an empty `program` (fact `P5`), so `remove` checks only the blocks with a `program`.

### The worktree index

The worktree index lists every worktree in the worktree root and every managed checkout, with its main checkout, branch, count of changed files, owner and `kind`. It is the `worktreeIndex` key of `tern.kv`, which the host half and every window read. When git cannot count the changes of one worktree, `list` still includes it and adds a warning, so one broken worktree does not stop the update.

Three writes change the index:

- A `list --all` answer replaces it, but keeps the entries that this window set or deleted after that run started. At most one `list --all` runs at a time, and a refresh starts at most one every 2 s.
- When `create` answers, the window half sets the entry before it opens the tab, so the first shell receives the worktree variables. An answer with the owner `main` does not set an entry.
- A teardown deletes the entry of the `removed` path and of the path that the window passed, because ovnfs can return a path through a symbolic link.

When `create` or a teardown changes an entry, the window half rereads `tern.kv` and changes only that entry, so it keeps the entries of the other windows.

### The spawn filter, the segment and the widget

Tern runs the `spawn` filter of `host.luau` before a shell pane starts and waits 50 ms for it, so the filter does not run a process. It expands a leading `~` in the `cwd`, selects the longest index path that contains it, and adds the worktree variables. On a miss or an error it returns nil. `spec.args` and `spec.env` are read-only tables that `table.clone` refuses, so the filter copies them field by field.

`tern.chrome.status` builds the worktree segment from the index only, because a formatter that runs for more than 4 ms fails and Tern pauses it. A formatter cannot call `tern.chrome.refresh`, so the window half calls it once after an index write that changes a segment. The worktree widget renders the same view. A plugin cannot put a widget in the bar, so the user adds it, and the segment shows only while the bar contains the Plugin segments widget.

### Setup commands

`create` reads the setup commands only for a new worktree with a GitHub `origin`, joins them with `&&`, and returns the line in `setup.line`. When `create` opens the tab, it waits at most 30 s for the prompt with `tern wait <block> --until prompt`, then types the line with `tern run`. The plugin runs `create --no-tab`, opens the tab, reads `at_prompt` of the new shell every 200 ms for at most 30 s, and types the line with `cx:run`. On Tern 0.9.40 the prompt wait ended in less than 0.1 s, even with a prompt theme (fact `W1`). The Carly `create` export replies only after the plugin types the line or stops waiting. The options file, not a file in the repository, lists the `rebuildable` segments, so a branch cannot cause a teardown to delete its own files.
