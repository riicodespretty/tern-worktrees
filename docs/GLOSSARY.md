# tern-worktrees

Git worktrees shown as Tern tabs, for the user and for agents, without Orca.

## Language

### Worktrees

#### Types of worktree

- **Worktree root**: The directory where the plugin creates linked worktrees, with one folder for each repository. [Work with omp and ovnfs](Work-with-omp-and-ovnfs.md) explains how `tern-wt` finds it. A checkout is not in the worktree root: ovnfs mounts it in its own folder, by default `~/checkouts`. _Avoid_: Workspace, worktree dir
- **Managed worktree**: A worktree that `tern-wt` creates, lists and tears down: a linked worktree at `<root>/<repo>/<slug>`, or a checkout named `<repo>-<slug>` that ovnfs opened on the main checkout. The CLI docs also call it tern-managed. In JSON, its owner is `tern` and its `kind` is `linked` or `checkout`. Toasts and pickers call both types a worktree. _Avoid_: Tern worktree, own worktree
- **Linked worktree**: A git worktree that `git worktree add` or `omp worktree add` creates, with its refs and settings in the git folder of the main checkout. `create` produces this type when the ovnfs binary is not found or the options file sets `checkout` to `linked`, and Relocate always does. _Avoid_: Plain worktree
- **Checkout**: A copy-on-write copy of a folder that ovnfs opens and mounts, with its own git folder in the state folder of ovnfs. A checkout is a managed worktree only when it has the form that **Managed worktree** describes. The main checkout is a different term: it is the working tree of the repository that is neither a linked worktree nor a checkout. _Avoid_: ovnfs worktree, copy-on-write worktree
- **omp-owned worktree**: A worktree in the omp worktree root that is not a managed worktree, for example a pull request checkout on the branch `pr-<n>` or a `/wt` session worktree of omp. `tern-wt` opens it in place and does not tear it down. _Avoid_: Foreign worktree, omp worktree
- **Pool worktree**: The detached linked worktree at `<worktree root>/.pool/<repo>` that `warm` keeps ready, so that the next `create` moves it to the new path. It has no branch, and no command shows it. _Avoid_: Spare worktree, cache worktree
- **Clone mode**: The omp setting `worktree.clone`. When it is true and the new worktree is a linked worktree, `create` adds it with `omp worktree add`, as a copy-on-write clone of the main checkout with its ignored files. _Avoid_: Copy mode, fast checkout

#### Tabs, sessions and rows

- **Worktree tab**: A Tern tab whose panes are in a managed worktree. _Avoid_: Branch tab
- **Repository session**: The one Tern session that contains the tabs of one repository: those of its main checkout and its worktree tabs. _Avoid_: Project session, workspace
- **Worktree row**: A row in the Tern command palette that opens the worktree tab of one branch or pull request. _Avoid_: Palette entry, worktree command

#### Worktree data in Tern

- **Worktree variables**: The environment variables `TERN_WT_PATH`, `TERN_WT_MAIN` and `TERN_WT_BRANCH` of a shell that starts in a worktree in the worktree root or in a managed checkout. _Avoid_: Worktree env, `TERN_WT_ROOT`
- **Worktree segment**: The part of the Plugin segments widget in the Tern widget bar that shows the branch and the number of changed files for the worktree of the focused pane. _Avoid_: Status badge, branch indicator
- **Worktree widget**: The `Worktree` widget that the plugin adds to the widgets of the Tern widget bar. It shows the same information as the worktree segment. _Avoid_: Branch widget, worktree status
- **Worktree index**: The list of all worktrees in the worktree root and all managed checkouts, with the main checkout, branch, number of changed files, owner and type of each one. The plugin stores it in Tern for the worktree variables, the segment and the widget. _Avoid_: Worktree cache, worktree map

#### Relocation and work to lose

- **Relocate**: To move the worktree of a branch into the worktree root from a directory outside the root. When git refuses the move, `create` recreates the worktree there and copies the ignored files that are hard to rebuild. _Avoid_: Adopt, migrate, import
- **Hard-to-rebuild file**: A file that is lost for good when the worktree is deleted: either an ignored file that is not build, install or tool output (the [Options file](Options-file.md) page lists that output), or a file in a submodule folder that is not initialized. At teardown, a file does not count when the file at the same path in the main checkout has the same bytes. _Avoid_: Secret file, precious file
- **Work to lose**: The work that is destroyed when a worktree is deleted: the changes, the new files that git does not track, the submodule commits that are not on any remote branch, and the hard-to-rebuild files. At teardown, a new file does not count when its name or a folder in its path starts with a dot, but a nested repository does. For a checkout, the commits and the stash entries that exist only in the checkout count too. _Avoid_: Dirty files, losses

### Teardown

- **Teardown**: The removal of a managed worktree and, depending on the teardown policy, of its branch. The toast after a teardown says `Deleted worktree`. That is the text the user sees, not a name for the step. _Avoid_: Cleanup, delete, close
- **Teardown policy**: The rule that decides what a teardown does with the branch: keep it, delete it when it is merged, or delete it. For a checkout, the policy applies to the branch of the same name in the main checkout. A teardown deletes that branch only when its tip is in the history of the HEAD commit of the checkout. _Avoid_: Delete mode, cleanup policy
- **Dry run**: A `remove --dry-run`, which runs every refusal check of a teardown without writing anything or using the network. When it passes, the plugin closes the tab and then tears down the worktree. _Avoid_: Preview, check-only remove
- **Trash folder**: The folder `<worktree root>/.trash`. A teardown moves a linked worktree into it, and a background process deletes it there. _Avoid_: Recycle bin, graveyard
- **Force delete**: A teardown that discards the work to lose in the worktree. It does not move any commit or file into the main checkout. The picker item removes the worktree without a check for running programs, then asks Tern to close the tab. By default, Tern asks the user before it closes a tab that runs a program. `tern-wt remove --force` fails with `busy_tabs` for such a tab. _Avoid_: Force remove, hard delete

### Repositories and settings

- **Clone root**: The directory that contains the clones of GitHub repositories, with one folder for each owner. _Avoid_: Projects dir, code root
- **Name with owner**: The form `<owner>/<name>` that identifies a GitHub repository, for example in `clone` and `new-repo`. _Avoid_: Full name, repo path
- **Options file**: The file with the user settings for the plugin, `config.json`. The [Options file](Options-file.md) page describes its keys. _Avoid_: Config, settings file
- **Setup commands**: The shell commands that the `setup` key of the options file lists for one repository. They run in the worktree tab of every new worktree, where the user sees them and can stop them. _Avoid_: Setup hook, post-create script, setup script
- **Repo picker**: The list from which the user selects a repository: one that is open in a session, one on GitHub, or a new one. _Avoid_: Project picker
- **Branch picker**: The list of the branches and pull requests of one repository. Its first rows are `New branch…`, `From issue…`, `Other repo…` and `Refresh list`. _Avoid_: Worktree picker
- **Issue branch**: The branch that `create --issue` creates or reuses for one GitHub issue, `fix/<number>-<words>` or `feat/<number>-<words>`. _Avoid_: Ticket branch, issue worktree

### Tests

- **Template repository**: A git repository that the test run builds once and each test copies, for example `plain` or `origin`. _Avoid_: Fixture repo, golden repo
- **Scenario test**: A test that calls `main` in the test process on a copy of a template repository, with real git and in-process fakes of the other tools. _Avoid_: Integration test, end-to-end test
- **Contract test**: A row of `test/contract.blackbox.test.ts`, which starts `bin/tern-wt` as a process and checks the exit code, the JSON line and the error envelope of one command. _Avoid_: Black-box case, smoke test
