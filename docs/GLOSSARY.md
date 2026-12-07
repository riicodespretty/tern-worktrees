# tern-worktrees

Git worktrees shown as Tern tabs, for the user and for agents, without Orca.

## Language

### Worktrees

**Worktree root**:
The directory where the plugin makes worktrees, one folder for each repository. When omp is installed and `TERN_WT_HOME` is not set, it is omp's default worktree root, usually `~/.omp/wt`, which also holds omp-owned worktrees. Then, when `omp config list --json` fails, the root is unknown and the commands fail with `omp_failed`.
_Avoid_: Workspace, worktree dir

**Managed worktree**:
A worktree at `<root>/<repo>/<slug>`, two levels below the worktree root, where `<repo>` is the folder name of the main checkout. `tern-wt` makes it, lists it and tears it down. The CLI docs also call it tern-managed, and `branches` gives it the owner `tern`.
_Avoid_: Tern worktree, own worktree

**omp-owned worktree**:
A worktree in the omp worktree root that is not a managed worktree, for example a pull request checkout on the branch `pr-<n>` or a `/wt` session worktree of omp. `tern-wt` opens it where it is and does not tear it down.
_Avoid_: Foreign worktree, omp worktree

**Clone mode**:
The omp setting `worktree.clone`, read in the repository when omp is installed, for each worktree root. When it is true, `tern-wt` makes each worktree that `create` adds with `omp worktree add`, as a copy-on-write clone of the main checkout with its ignored files. A rebuilt relocation uses plain git.
_Avoid_: Copy mode, fast checkout

**Worktree tab**:
A Tern tab with its panes in a managed worktree.
_Avoid_: Branch tab

**Repository session**:
The one Tern session that holds the tabs of one repository: its main checkout and its worktree tabs. The plugin opens each worktree tab there, and makes the session when the repository has none.
_Avoid_: Project session, workspace

**Worktree row**:
A row in the Tern command palette that opens the worktree tab of one branch or pull request.
_Avoid_: Palette entry, worktree command

**Worktree variables**:
The environment variables `TERN_WT_PATH`, `TERN_WT_MAIN` and `TERN_WT_BRANCH` of a shell that starts in a worktree in the worktree root or in a managed checkout. They name the worktree, its main checkout and its branch.
_Avoid_: Worktree env, `TERN_WT_ROOT`

**Worktree segment**:
The part of the Plugin segments widget of the Tern widget bar that shows the branch of the worktree of the pane with the focus. When that worktree has changed files, the segment also shows the number of changed files. It shows only while the widget bar holds the Plugin segments widget.
_Avoid_: Status badge, branch indicator

**Worktree index**:
The list of each worktree in the worktree root and each managed checkout, with its main checkout, its branch, its number of changed files, its owner and its type, linked worktree or checkout. The plugin keeps the list in Tern for the worktree variables, the worktree segment and the Worktree widget.
_Avoid_: Worktree cache, worktree map

**Relocate**:
To move the worktree of a branch into the worktree root from a directory that is not in the root. The worktree then is a managed worktree. When the worktree must be made again, the ignored files that are hard to rebuild come along. A file in a submodule folder that is not initialized stops Relocate.
_Avoid_: Adopt, migrate, import

**Hard-to-rebuild file**:
A file that a delete of the worktree loses for good: an ignored file that no build, install or tool run makes again, for example a `.env` file, or a file in a submodule folder of the worktree that is not initialized, which git does not list. The loss of a hard-to-rebuild file counts as work to lose. Ignored build output, installed packages and tool caches are not hard to rebuild. An ignored file with a path segment that the options file lists for the repository in `rebuildable` is also not hard to rebuild. At teardown, a copy with the bytes of the file at the same path in the main checkout also does not count.
_Avoid_: Secret file, precious file

**Work to lose**:
The changes, the new files that git does not track, the submodule commits that no remote branch holds, and the hard-to-rebuild files that a delete of a worktree destroys. For a checkout, also the commits of its `HEAD`, branches and tags that no remote and no local branch or tag of the main checkout holds, and its stash entries. A submodule commit is not work to lose when `HEAD` of the main checkout records it or a commit after it, and the submodule folders of the main checkout and of the worktree hold the recorded commit.
_Avoid_: Dirty files, losses

### Teardown

**Teardown**:
The removal of a managed worktree and, as the teardown policy says, of its branch. The toast after a teardown says `deleted worktree`. That is the text the user sees, not a name for the step.
_Avoid_: Cleanup, delete, close

**Teardown policy**:
The rule that tells a teardown what to do with the branch: keep it, delete it when merged, or delete it.
_Avoid_: Delete mode, cleanup policy

**Force delete**:
A teardown that discards the work to lose in the worktree. It does not close a tab that runs a program.
_Avoid_: Force remove, hard delete

### Repositories and settings

**Clone root**:
The directory that holds the clones of GitHub repositories, one folder for each owner.
_Avoid_: Projects dir, code root

**Name with owner**:
The form `<owner>/<name>` that identifies a GitHub repository, for example in `clone` and `new-repo`.
_Avoid_: Full name, repo path

**Options file**:
The file of user settings for the plugin: the teardown policy, the clone root, the hotkeys, the fix labels of issue branches and the setup commands.
_Avoid_: Config, settings file

**Setup commands**:
The shell commands that the `setup` key of the options file lists for one repository, by its name with owner. They run in the worktree tab of each new worktree of that repository, where the user sees them and can stop them.
_Avoid_: Setup hook, post-create script, setup script

**Repo picker**:
The list from which the user selects a repository: one open in a session, one on GitHub, or a new one.
_Avoid_: Project picker

**Branch picker**:
The list of the branches and pull requests of one repository. The user selects one, selects `New branch…` and types the name of a new branch, selects `From issue…` to start from a GitHub issue, or selects `Refresh list` to get a new list.
_Avoid_: Worktree picker
