# tern-worktrees

`tern-worktrees` shows git worktrees as Tern tabs. This page tells how the plugin and the CLI work and why. Install is in the [README](https://github.com/riicodespretty/tern-worktrees/blob/main/README.md). The user pages are [Usage](Usage.md), [Worktree variables](Worktree-variables.md), [Work with omp and ovnfs](Work-with-omp-and-ovnfs.md) and the [Options file](Options-file.md). The [agent skill](https://github.com/riicodespretty/tern-worktrees/blob/main/skills/tern-worktrees/SKILL.md) is the reference of each command, its result fields and its error codes. The [decisions](decisions.md) give the cause of each design decision, the [facts](ovnfs-facts.md) record what ovnfs, Tern, omp, git and gh printed, and the [glossary](GLOSSARY.md) holds the terms. [CONTRIBUTING.md](https://github.com/riicodespretty/tern-worktrees/blob/main/CONTRIBUTING.md) tells how to change the code.

## Why worktrees move from Orca to Tern

Before this plugin, Orca made the worktrees and showed each one in its own app, so each worktree was in two apps with two lists of open work. With this plugin, Tern opens each worktree as a tab in the session of its repository, and the close of the tab asks to tear the worktree down. Agents use the same `tern-wt` CLI, so a worktree that an agent makes is a tab that the user sees.

A branch can still have an Orca worktree. When the user picks that branch, the plugin offers to relocate the worktree into the worktree root. After a relocation, Orca shows the previous path as missing. The plugin does not change the Orca data.

## Architecture

- `tern-wt`, a Bun and TypeScript CLI in `src/`, is the single implementation of each git, gh and path rule. It has one folder for each domain and `src/commands/<name>/` for each command. It uses only `node:` built-in modules, so Bun runs it from source.
- The window half of the plugin is `window.luau` and the modules of `lib/`. It opens the native pickers and prompts of Tern, turns each answer into a CLI call, keeps each worktree tab matched to its worktree, keeps the worktree rows, the worktree index, the worktree segment and the worktree widget current, and types the setup commands into a new worktree tab.
- The host half, `host.luau`, holds only the spawn filter, which gives the worktree variables to a new shell.

The agent skill and the Carly exports give agents the same CLI, so the user and the agents get the same behavior.

### The CLI

Each command prints one JSON line, and each failure has an error code. The window half reads the code to select its next step, for example `worktree_exists_elsewhere` opens the Relocate picker. Help prints plain text with exit 0 before the CLI reads the options file. The command table of `src/cli/usage.ts` gives the dispatch, the help text and the headings of the skill.

`create` and `remove` read their facts first, all at the same time, then a pure function makes the plan, and `runPlan` runs its steps. Each step can have an undo and the plan can have a fallback: a claim of a pool worktree falls back to `git worktree add`, and a move to the trash folder falls back to `git worktree remove`. Each other command reads, then shapes the output. At most 8 child processes run at the same time, and `list`, `repos` and `resolve` keep the order of their input.

`tern-wt serve` reads one request `{"id", "argv", "input"}` on each line of its standard input, runs the requests at the same time through `main`, and writes one line `{"id", "code", "stdout", "stderr"}` for each. The window half keeps one `serve` child, so a call costs no Bun start. When the child exits, the calls that wait for it run again as one process each, and the next call starts a new child. A call with no answer after 120 s fails. When its child is the current one, the window half closes the standard input of that child, and the next call starts a new child. The child with the closed input answers its other waiting calls, then ends. At `unload`, the window half closes the standard input of the child and does not kill it, so a request in flight finishes. 125 s after the end of its input, 5 s after the timeout of each call that waits for it, a child ends the processes that its requests still wait for and exits.

`branches` lists the local branches, the branches on `origin` and the branch of each managed checkout that is not one of them, each once, newest commit first. `branches --offline` reads only local refs: no fetch, no pull request list and no GitHub lookup of the default branch. The worktree rows use it, so most of their refreshes cost no network traffic.

`list`, `branches` and `resolve` call `ovnfs ls --json` once and filter the list in the process. For a folder in a checkout, they use the folder that ovnfs opened the checkout on, because git does not give the main checkout for a folder in a checkout. When `ovnfs ls` fails, the three commands fail with `ovnfs_failed`: a `list` answer with no checkout rows replaces the whole worktree index, and the tabs of the checkouts then lose their teardown picker. `list` reads `checkoutRoot` from `ovnfs status --json`, which prints the mount folder also before the first checkout.

`checkoutAt` in `src/git/layout/layout.ts` compares the path that git prints with the real path of a folder, because git resolves each symbolic link. `repoRoot` and `checkoutAt` read the layout with one `git rev-parse`, then apply the four rules of `mainCheckoutOf`, in this order:

1. A bare repository has no main checkout. This also holds for a bare repository named `.git` and the folder that holds it.
2. A `.git` folder in the top folder is the usual layout, and it costs one git call.
3. A linked worktree, or a folder in a git folder, gets the main checkout from the name of its common git folder.
4. A submodule folder, which `--show-superproject-working-tree` shows, is not a repository, so its panes do not become repositories in the window.

A test of the `.git` name alone misses a main checkout that keeps its git folder elsewhere (`git clone --separate-git-dir`). `create` refuses a linked worktree of such a main checkout with `not_managed`, because git records no path from that worktree back to the main checkout. An ovnfs checkout keeps its git folder in the state folder of ovnfs (fact `ovnfs-layout`), so with `"checkout": "linked"` a folder in a checkout is a repository of its own.

### The links of the CLI and the skill

Tern has no install hook, and `tern plugin install` only copies the package into the plugin folder. Thus each load of the window half starts a 0 ms timer that runs `tern-wt setup` from the plugin folder. `setup` links `~/.local/bin/tern-wt` and `~/.agents/skills/tern-worktrees` to the real path of the package that it runs from. A load has a budget of 50 ms, and Tern disables a plugin that goes over it, so the load starts no process.

`setup` runs at each load, so a second run changes nothing and shows no toast. It checks each link and its parent folders before it changes something, so a `path_conflict` keeps the machine as it was. When two windows start together and the link of the other run is there with the same target, `setup` gives `kept`. `setup` writes only in `~/.local/bin` and `~/.agents`, so it does not make Tern load a linked plugin again.

omp reads `~/.omp/agent/skills` and `~/.agents/skills`. When the two copies of a skill are different, omp loads the second one as `agents/tern-worktrees` and warns (omp 19.4.8). Thus `setup` reports the link of earlier versions at `~/.omp/agent/skills/tern-worktrees` as `oldSkillLink`, and the window half opens a picker with `Remove the old skill link` and `Keep it`. Keep writes the link path to the `keptOldSkillLink` key of `tern.kv`, so the next loads ask nothing.

### omp

[Work with omp and ovnfs](Work-with-omp-and-ovnfs.md) gives the rules of the worktree root and of clone mode. `src/omp/omp.ts` is the one module that runs omp. The root comes from `omp config list --json` run in `/`, so the settings of a project cannot move it. When that run fails, the commands that need the root fail with `omp_failed`: a fallback root can put new worktrees where omp does not see them, hide the managed worktrees from `list` and `remove`, and relocate an omp-owned worktree.

When the main checkout has the branch, `create` opens the main checkout where it is, with `owner: "main"`. git cannot move the main working tree, and a move of the branch into a new worktree first changes the `HEAD` of the main checkout, which the user did not ask for.

In clone mode, omp sets no upstream, so for a new branch `create` first runs `git branch`, which applies `branch.autoSetupMerge` as `git worktree add -b` does. The teardown skips an ignored file with the bytes of the file at the same path in the main checkout. It compares sizes first, then the bytes in fixed-size chunks, so a large artifact does not load into memory. A rebuilt relocation uses plain `git worktree add`, because it copies the ignored files of the first worktree.

The clone copies the `.git` file of each submodule, with a relative path that goes to no git folder in a linked worktree. Thus `create` reads the submodule paths from each `.gitmodules` file, copies `.git/modules` of the main checkout into the git folder of the worktree (copy-on-write where the file system can), and only after that copy deletes the broken `.git` files. `git submodule update --init --recursive` then writes a correct `.git` file for each submodule and keeps the files of the clone. When the copy fails, `create` keeps the `.git` files and adds the warning `submodule repair failed: <error>`. With no `.gitmodules`, this step starts no process.

### ovnfs checkouts

For a new checkout, `create` resolves the start commit in the main checkout and runs `ovnfs new <main> --name <repo>-<slug> --rev <commit>`. ovnfs 0.13.1 refuses a name with a character that is not in `[a-z0-9._-]`, so `checkoutName` makes the name lowercase and makes each such character `-`. Then `git switch` with the start point runs in the checkout, so `branch.autoSetupMerge` gives the upstream that `git worktree add -b` gives, and the `post-checkout` hook of the repository runs. A checkout opened with `--rev` has empty submodule folders (fact `ovnfs-submodules`), so `create` runs `git submodule update --init --recursive` in it.

When that step or `gh pr checkout` fails, `create` removes the checkout with `ovnfs rm --force`. When that removal fails too, the checkout stays with a detached `HEAD`, and the next `create` of the branch finishes it. The skill gives the messages and the rules of this left checkout and of its lock.

The lock file holds the process id and the start time (`ps -o lstart=`) of its `create`. `create` writes that text to a file of its own, then links the lock file to it, so no reader sees a partial lock, and the link fails while a lock is on disk. A lock is stale when no process has its id, or when the process with that id has a different start time. The next `create` moves a stale lock aside once and removes it only when it still holds the text that `create` read. One limit stays: that move can take away the live lock of a second `create` that got the stale lock a moment before. When a third `create` links its lock in that moment, the second and the third `create` each hold the checkout. This needs a lock that a stopped `create` left and three `create` runs of one branch at the same time.

A checkout has the refs of the time when ovnfs opened it. Before it finishes a left checkout, `create` runs the guard of work to lose, which fetches `origin` in the git folder of the checkout, then copies the start ref of the main checkout into the checkout with `git fetch`. A local branch of the checkout gets the commit of the main checkout also when that is not a fast-forward, because the guard refused the checkout first when it held commits of its own. A remote-tracking ref gets the commit of the main checkout when the main checkout holds the commit of that ref, or when the fetch of the guard wrote the ref. Each other remote-tracking ref moves only by a fast-forward, and git refuses the copy of a ref with a commit that the main checkout does not hold.

`remove` looks up a checkout only for a path that is not in the worktree root, so a broken ovnfs does not stop the teardown of a linked worktree. A checkout has a git folder of its own, so its commits, its tags and its stash entries stay only in the checkout until a push, and `ovnfs rm` deletes them. The guard reads the remote-tracking tips, fetches `origin` in the checkout, and gives the tips that it read first to `git rev-list --stdin`. Two reads of the main checkout then drop each commit that the main checkout holds: `git cat-file --batch-check` reads the commits on its standard input, so the length of the list does not change the command line, and `git rev-list --glob=refs/remotes/ovnfs --not --exclude=refs/remotes/ovnfs/* --all` lists the commits that only the `ovnfs/` remotes hold, because `ovnfs rm` removes those remotes. A test of the refs of the main checkout cannot replace the object read: the checkout starts with the stash entries and the branches of the main checkout, which then move.

The merge check of a checkout runs in the checkout before `ovnfs rm`, so its fetch runs there too. The policy deletes the local branch of the main checkout only when the `HEAD` of the checkout holds its tip, and only while that branch still points at the tested tip. `git branch -D` also removes the `branch.<branch>.*` settings, and git refuses a branch that a worktree, a paused `git rebase` or a `git bisect` holds. `ovnfs rm` removes its own `ovnfs/<name>` remote (fact `rm-force-folder`).

The guard lists ignored files with `git ls-files -z --others --ignored --exclude-standard --directory`, so git gives an ignored folder as one entry and does not read `node_modules`. `ignoredEntries` drops each entry with a segment of the built-in or the `rebuildable` list, reads each other folder entry, and gives a nested repository or a folder that it cannot read as one entry. git before 2.32 misses the ignored files in a folder that is not ignored. When teardown drops a new dot file, the guard also examines each folder of a new file for a `.git` entry, or for `HEAD`, `objects` and `refs`, because git lists the files of some nested repositories one by one. `dirtyFiles` hides the new files of a submodule from the status of its parent, because the guard reads the status of each submodule too. The submodule check uses `git ls-tree --format`, so the CLI needs git 2.36.

### Linked worktrees: the pool, the fetch and the trash folder

`create --branch` fetches `origin` only when `FETCH_HEAD` is missing, empty, older than 120 s, or from a different URL. The compare drops the user part of the `origin` URL, as `transport_anonymize_url` of git writes it. The branch picker runs an online `branches` just before a pick, so a pick from the plugin does not fetch again. `--pr` and `--issue` always fetch, so `create` sees a branch that a teammate pushed a minute before.

The pool worktree `<worktree root>/.pool/<repo>` is a detached worktree at `origin/HEAD`. `create` claims it with `git worktree move` and moves it to the branch. When the pool worktree is at the start commit, `create` makes the branch with `git branch`, checks with `git diff-tree --quiet` that the trees are the same, and points `HEAD` at the branch, so no file changes. Else it runs `git switch`. A failure removes the claimed folder and runs `git worktree add`. Then a background `tern-wt warm` makes the next pool worktree. The window half also starts `warm` when the branch picker of a repository opens.

`remove` of a linked worktree without `--force` detaches its `HEAD` at the tip, moves it to `<worktree root>/.trash/<uuid>`, and checks the work and `HEAD` again, because git moves a dirty worktree. On a difference it locks the entry, moves it back, unlocks it at the restored path, and gives the refusal of the first check. When the move back fails or a file or folder is at the path of the worktree again, the entry stays in `.trash`, locked, and one `git_failed` message names it. A background run then runs `git worktree remove` for its own entry and for each entry of `.trash` that moved there 60 s or more before, which also clears what a stopped run left. git refuses a worktree with a new file, so the run passes one `--force` for its own entry when the check after the move found a new dot file that does not count. Each other entry gets no `--force`. The worktree list reader of `src/git/worktrees/worktrees.ts` hides `.pool` and the UUID entries of `.trash` from each caller.

### Issue branches

`create --issue` reads the issue with `gh issue view --json number,title,labels,issueType,state`, which needs gh 2.94.0. `create` selects the branch after the fetch, and `--suggest` does not fetch. `create` reads the `ternIssue` of a related branch from the git config, and of a branch of a checkout from the config of that checkout. It writes `ternIssue` with `git -C <worktree> config`: for a linked worktree that is the config of the main checkout, and a checkout has a config file of its own (fact `ternissue-config-isolation`), so `ovnfs rm` deletes the setting with the checkout. The `issue-ref` command parses references, so the window half needs no copy of the parser in Luau.

## The plugin

### Worktree rows

With `tern.command`, the window half registers one command in the `Worktrees` group for each branch and each open pull request of each repository that a pane shows. A row runs `tern-wt create`, as the branch picker does. Its `available` hook only reads tables, so the row shows when the `cwd` of the active pane belongs to its repository. A branch that goes away keeps its command, and `available` hides it.

A local refresh runs `branches --offline` and keeps the pull request rows of the last network refresh. A network refresh runs `branches`. A trigger gets a network refresh when the last one of that repository is older than the Tern setting `git.auto_fetch_minutes`, which the window half reads at each trigger. A press of the hotkey counts as a network refresh, and with 0 no trigger starts one. These events start a refresh: the start of the window, focus on a pane, a change of the `cwd` of the active pane, the `command_finished` and `agent_finished` events, and a create or remove from the plugin or the Carly exports, for the repository of its worktree only.

### Native pickers and prompts

Each picker and prompt is a native dialog of Tern: `cx:pick` for a list and `cx:prompt` for a line of text. Release 0.1.0 showed a dialog of its own in a floating block. Tern gave the plugin an incorrect id for a pane with an id generation above `0xfff`, so the float failed and the dialog split the pane. The native pickers work from such a pane. The window half calls `tern.chrome.widget` and listens to `agent_finished`, so it needs Tern 0.9.40.

`choose` and `prompt_text` in `lib/ui.luau` wrap the two. When a callback gets no `cx`, it returns at once. When it gets an error, it shows `Picker failed` or `Prompt failed` and gives the error to the next step. Escape gives nil, and the plugin reads an empty prompt as Escape. Tern keeps the state of an open dialog, so the plugin keeps no record of it.

`cx:pick` filters on the label only, not on the dim text. Thus a pull request item has its branch in its label, `#<n> <title> · <branch>`, and the `worktree` text of a branch is dim text. `cx:prompt` checks nothing while the user types, so the CLI checks a new branch name on Enter, and on `bad_args` the prompt opens again with the typed name. The native picker has no keys of its own for an item, so Tear down has no `⌫` key. A native picker gets the focus, so a key that the user types for a pane goes to the picker.

`From issue…` reads the clipboard with `pbpaste`, a macOS command. The clipboard text fills the prompt only when it is an issue URL of 200 bytes or less on one line. The window half gives the clipboard text and the prompt text to `issue-ref --stdin` on standard input, so `ps` does not show them on a command line. The picker filter cannot catch a pasted URL, so the issue entry is a prompt, then a second prompt with the suggested branch name. For a different repository, the plugin uses an open session with a matching `origin`, else offers `Clone <owner>/<repo>`. The CLI clones nothing on its own: `not_cloned` carries the clone `path` and the `repo`.

### Pickers and sessions

When the hotkey runs, the window half sends the folder of each pane to `resolve`, which gives the repository root of each. The branch picker opens for the repository of the pane with the focus. A pane with no folder uses the `cwd` of its agent from `cx.agents:list()`, else the first known folder of a different pane in its tab. A folder in no repository uses the root of the first pane of the session, and a session with no repository opens the repo picker. When `resolve` fails, the picker still opens. When the user presses the hotkey again before a picker opens, the newest press wins.

A new worktree tab opens in the repository session, or in a new session. The window half looks at each pane of each tab of a session, and selects in this order:

1. A session with a pane in the main checkout of the repository. A folder of a linked worktree in the index does not count, also when it is in the folder of the main checkout.
2. A session with the name of the repository, the folder name of its root.
3. A session with a pane in the repository, for example in a linked worktree.

On a tie, the oldest session (the lowest id) gets the tab. When `create` answers, the window half first fills the root of each pane folder that it does not know from the worktree index, and sends only the folders that are still unknown to `resolve`. With none left, the tab opens with no second CLI call. Thus a session that opened after the window start gets the tab, and the window half makes no second session.

A parked pane has no tab, and a parked pane in a worktree counts as a pane of a different tab, so a park that closes the last tab of a worktree opens no picker. When the user opens a worktree with only parked panes, the window half calls `unpark` on the first one and moves it into a new tab of the repository session, with the name of the branch. When that session has no tab, it opens a tab, deals the pane into it and closes the shell of that tab. With no session, it makes one first. When each pane of a session is parked, the window half keeps the repository of that session. A new load of the plugin clears that record, so the window half can then make a second session. When a move fails, it parks the pane again and opens a new tab.

### The branch picker cache

`branches` fetches `origin`, lists the open pull requests and asks GitHub for the default branch. On one real repository it ran for 9.6 s, against 0.1 s for `branches --offline`. Thus the window half keeps the last online answer of each repository root, the branch picker cache, which the worktree rows share. The first open in a window waits for an online answer with the toast `Loading branches…`, then `Branches loaded`. Each subsequent open shows the cache at once and runs `branches` in the background with `Refreshing branches…`. When that run ends, a toast compares the items of the two answers (ids, labels, dim text and groups): `Branches changed: select Refresh list` or `Branches refreshed: no changes`. Tern has no call that closes a toast, so each new toast replaces the last one, and each toast has its text in the title, because Tern cuts the second line short.

`cx:pick` gets its items when it opens, so `Refresh list` closes the picker and opens it again. When the items of the cache are different from the shown items, it opens with the cache and runs nothing. Else it joins an online run in flight, or starts one, and a failed run opens the picker again with the cache after `Branch refresh failed: <cause>`.

Each repository root has at most one `branches` at a time, for the cache and the rows together. A request during a run queues one more run, which is online when one of the requests is online. A press while a background run runs joins it. When the pull request list fails, `branches` still succeeds with `prsFailed: true`, and the cache keeps its pull requests. Tern can give the callback of a process no `cx`, so a run with no answer after 120 s, the timeout of each CLI call, counts as gone: the next trigger starts a new run, and a late answer does not count. The worktree index has the same bound for `list --all`.

After a create or a teardown, the cache of its repository refreshes as a background trigger of the rows, with no toast. The cache is in the memory of the window, not in `tern.kv`, so a reload waits for `branches` once. A cache in `tern.kv` needs a shape check and a merge with the other windows, and can show the answer of a window that closed days before.

### Close interception

A tab is a worktree tab when one of its panes is in a managed worktree: the longest index path that holds the folder of the pane has the owner `tern`. The window half tells the owner only from the index, which `list --all` and `create` fill, and reads no `.git` file. It updates its map of worktree tabs when a tab or pane opens, a folder changes, a pane gets focus, and after each `list --all` answer. Tern fires no event for a tab from the daemon (a restored tab, or a tab of a different window), so such a tab becomes a worktree tab when a pane gets focus. A pane in a folder of the worktree root or the checkout root with no index entry requests a `list --all`.

The window half keeps the last `root` and `checkoutRoot` of a `list --all` answer in `tern.kv`, because at load it cannot wait for the CLI. The root is a rule of the CLI, so `TERN_WT_HOME` does not occur in Luau.

The `close_tab` and `close_pane` overrides catch the close keys before the tab closes, with the picker `Closing worktree tab · <path>`: Keep worktree, then Tear down. Escape keeps the tab and the worktree, and a picker error counts as Keep worktree. The `tab_closed` event catches each other close, with the picker `Worktree tab closed · <path>`. A tab with panes in two worktrees gets one picker for each. A tab that shares its worktree with a different open tab closes with no picker, and `tern close <block>` on the last pane of a tab shows no picker (Tern 0.8.0).

Before the first picker of a close, the window half reads the options file. It runs `tern-wt config` only when the text changed since the last run, and the Tear down detail shows the teardown policy, with the checkout text of `CHECKOUT_POLICY` for a `kind` `checkout`. When `config` fails, Tear down has no detail.

Tear down runs `remove <path> --keep-tab --dry-run`. When the dry run passes, the tab closes at once, and the real `remove --keep-tab` runs behind it. Its result shows the toast of the teardown. A failure of the real run shows only `Teardown failed: <message>`, and the worktree stays, at its path or in the trash folder. A refusal of the dry run shows `Teardown failed: <cause>` and a picker with Retry and Force delete. For work to lose, the cause lists at most 10 entries, the hard-to-rebuild files first, then `and <n> more`. For Force delete, `remove --force` runs first and the tab closes after it, as in release 0.4.3. `Deleting worktree <branch>…` shows while a `remove` runs.

`tern-wt remove` without `--keep-tab` reads each block of the worktree with `tern process <block> --json`, parked panes included. A shell at its prompt is idle when `pgrep -l -P <pid>` gives no child, so a background job makes the block busy, and so does a prompt helper, for example `gitstatusd`. The block of `$TERN_PANE` is idle when its foreground process is this `tern-wt remove`, and `remove` keeps it open, because its close stops the run. Tern 0.9.40 gives a block that is not a terminal an empty `program` (fact `P5`), so `remove` reads only the blocks with a `program`.

### The worktree index

The worktree index lists each worktree in the worktree root and each managed checkout, with its main checkout, branch, count of changed files, owner and `kind`. It is the `worktreeIndex` key of `tern.kv`, which the host half and each window read. When git cannot count the changes of one worktree, `list` still gives it with a warning, so one broken worktree does not stop the update.

Three writes change the index. A `list --all` answer replaces it, but it keeps the entries that this window set or deleted after that run started. At most one `list --all` runs at a time, and a refresh starts at most one in each 2 s. When `create` answers, the window half sets the entry before it opens the tab, so the first shell gets the worktree variables. The answer with owner `main` sets no entry. A teardown deletes the entry of the `removed` path and of the path that the window passed, because ovnfs can give a path through a symbolic link. Each write reads `tern.kv` again and changes only its own entry, so a window keeps the entries of the other windows.

### The spawn filter, the segment and the widget

Tern runs the `spawn` filter of `host.luau` before a shell pane starts and waits 50 ms for it, so the filter runs no process. It expands a leading `~` in the `cwd`, selects the longest index path that holds it, and gives the worktree variables. On a miss or an error it returns nil. `spec.args` and `spec.env` are read-only tables that `table.clone` refuses, so the filter copies them field by field.

`tern.chrome.status` gives the worktree segment from the index only, because a formatter that runs for more than 4 ms fails and Tern pauses it. A formatter cannot call `tern.chrome.refresh`, so the window half calls it once after an index write that changes a segment. The worktree widget renders the same view. A plugin cannot put a widget in the bar, so the user adds it, and the segment shows only while the bar holds the Plugin segments widget.

### Setup commands

`create` reads the setup commands only for a new worktree with a GitHub `origin`, joins them with `&&`, and gives the line in `setup.line`. When `create` opens the tab, it waits at most 30 s for the prompt with `tern wait <block> --until prompt`, then types the line with `tern run`. The plugin runs `create --no-tab`, opens the tab, reads `at_prompt` of the new shell each 200 ms for at most 30 s, and types the line with `cx:run`. On Tern 0.9.40 the prompt wait stopped in less than 0.1 s, also with a prompt theme (fact `W1`). The Carly `create` export replies only after the plugin types the line or gives up. The options file, not a file in the repository, lists the `rebuildable` segments, so a branch cannot make teardown delete its own files.
