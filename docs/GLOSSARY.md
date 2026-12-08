# tern-worktrees

Git worktrees shown as Tern tabs, for the user and for agents, without Orca.

## Language

### Worktrees

**Worktree root**:
The directory where the plugin makes linked worktrees, one folder for each repository. When omp is installed and `TERN_WT_HOME` is not set, it is omp's default worktree root, usually `~/.omp/wt`, which also holds omp-owned worktrees. Then, when `omp config list --json` fails, the root is unknown and the commands fail with `omp_failed`. A checkout is not in the worktree root: ovnfs mounts it in its own folder, by default `~/checkouts`.
_Avoid_: Workspace, worktree dir

**Managed worktree**:
A worktree that `tern-wt` makes, lists and tears down, of one of two types. A linked worktree is at `<root>/<repo>/<slug>`, two levels below the worktree root, where `<repo>` is the folder name of the main checkout. A checkout has the name `<repo>-<slug>`, and ovnfs opened it on the main checkout. The CLI docs also call it tern-managed. JSON gives it the owner `tern` and the `kind` `linked` or `checkout`. Toasts and pickers call the two types a worktree.
_Avoid_: Tern worktree, own worktree

**Linked worktree**:
A git worktree that `git worktree add` or `omp worktree add` makes. Git keeps its refs and its settings in the git folder of the main checkout. A managed worktree of this type is in the worktree root. `create` makes this type when the ovnfs binary is not found, or when the options file sets `checkout` to `linked`. A relocation always makes a linked worktree. When a branch has a linked worktree in the worktree root, `create` opens that worktree and makes no checkout. When the linked worktree of the branch is in a different folder, `create` gives `worktree_exists_elsewhere`, and Relocate moves that worktree into the worktree root.
_Avoid_: Plain worktree

**Checkout**:
A copy-on-write copy of a folder that ovnfs opens and mounts, by default at `~/checkouts/<name>`. Git works in it with a git folder of its own in the state folder of ovnfs. Its local branches and its `origin` refs are those of the folder at the time ovnfs opened it. When the ovnfs binary is found and the options file does not set `checkout` to `linked`, `create` opens a checkout of the main checkout for each new managed worktree. The name of that checkout is `<repo>-<slug>`. `tern-wt` lists and tears down only these checkouts. A checkout is not a managed worktree when its name has a different form, or when ovnfs opened it on a different folder. An example is the checkout of an agent. The main checkout is a different term. It is the working tree of the repository that is not a linked worktree and not a checkout, for example a clone in the clone root.
_Avoid_: ovnfs worktree, copy-on-write worktree

**omp-owned worktree**:
A worktree in the omp worktree root that is not a managed worktree, for example a pull request checkout on the branch `pr-<n>` or a `/wt` session worktree of omp. `tern-wt` opens it where it is and does not tear it down.
_Avoid_: Foreign worktree, omp worktree

**Clone mode**:
The omp setting `worktree.clone`, read in the repository when omp is installed, for each worktree root. When it is true and `create` makes a linked worktree, `create` makes it with `omp worktree add`, as a copy-on-write clone of the main checkout with its ignored files. When `create` makes a checkout, clone mode does not apply, because ovnfs makes the checkout. A rebuilt relocation uses plain git.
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
The part of the Plugin segments widget of the Tern widget bar that shows the branch of the worktree of the pane with the focus. When that worktree has changed files, the segment also shows the number of changed files. It shows only while the widget bar holds the Plugin segments widget. A click on the segment opens the branch picker of the repository of that pane.
_Avoid_: Status badge, branch indicator

**Worktree widget**:
The `Worktree` widget that the plugin adds to the widgets of the Tern widget bar. The user puts it in the bar. It shows the branch and the number of changed files of the worktree of the pane with the focus, as the worktree segment does, and a click on it opens the same branch picker. The worktree segment stays.
_Avoid_: Branch widget, worktree status

**Worktree index**:
The list of each worktree in the worktree root and each managed checkout. Each entry holds the main checkout, the branch, the number of changed files, the owner and the type of one worktree: linked worktree or checkout. The plugin keeps the list in Tern for the worktree variables, the worktree segment and the Worktree widget.
_Avoid_: Worktree cache, worktree map

**Relocate**:
To move the worktree of a branch into the worktree root from a directory that is not in the root. The worktree then is a managed worktree. When the worktree must be made again, the ignored files that are hard to rebuild come along. A file in a submodule folder that is not initialized stops Relocate.
_Avoid_: Adopt, migrate, import

**Hard-to-rebuild file**:
A file that a delete of the worktree loses for good. It is one of two types. The first is an ignored file that no build, install or tool run makes again, for example a `.env` file. The second is a file in a submodule folder of the worktree that is not initialized: git does not list such a file. The loss of a hard-to-rebuild file counts as work to lose. Ignored build output, installed packages and tool caches are not hard to rebuild. An ignored file is such output when a part of its path is in the built-in list, for example `node_modules`, `.venv` or `__pycache__`, or in the `rebuildable` list of its repository in the options file. A file with a name that ends with `.tsbuildinfo` is also such output. At teardown, a copy with the bytes of the file at the same path in the main checkout also does not count.
_Avoid_: Secret file, precious file

**Work to lose**:
The changes, the new files that git does not track, the submodule commits that no remote branch holds, and the hard-to-rebuild files that a delete of a worktree destroys. For a checkout, work to lose also includes the stash entries and the commits of its `HEAD`, branches and tags that no remote-tracking branch of the checkout holds and that the main checkout does not hold. The main checkout holds a commit while its git objects have it, unless only its `refs/remotes/ovnfs/` refs hold it. A submodule commit is not work to lose when `HEAD` of the main checkout records it or a commit after it, and the submodule folders of the main checkout and of the worktree hold the recorded commit.
_Avoid_: Dirty files, losses

### Teardown

**Teardown**:
The removal of a managed worktree and, as the teardown policy says, of its branch. The toast after a teardown says `deleted worktree`. That is the text the user sees, not a name for the step.
_Avoid_: Cleanup, delete, close

**Teardown policy**:
The rule that tells a teardown what to do with the branch: keep it, delete it when merged, or delete it. For a checkout, the branch is in the checkout. The main checkout can also have a local branch of that name. The policy deletes that branch only when the HEAD commit of the checkout holds its tip.
_Avoid_: Delete mode, cleanup policy

**Force delete**:
A teardown that discards the work to lose in the worktree. It moves no commit and no file into the main checkout. It does not close a tab that runs a program.
_Avoid_: Force remove, hard delete

### Repositories and settings

**Clone root**:
The directory that holds the clones of GitHub repositories, one folder for each owner.
_Avoid_: Projects dir, code root

**Name with owner**:
The form `<owner>/<name>` that identifies a GitHub repository, for example in `clone` and `new-repo`.
_Avoid_: Full name, repo path

**Options file**:
The file of user settings for the plugin: the teardown policy, the clone root, the hotkeys and the setup commands. It also holds three more settings. `checkout` sets the type of new managed worktrees. `rebuildable` adds path segments of build, install or tool output for each repository. `issueBranch.fixLabels` lists the labels that give an issue branch the prefix `fix`.
_Avoid_: Config, settings file

**Setup commands**:
The shell commands that the `setup` key of the options file lists for one repository, by its name with owner. They run in the worktree tab of each new worktree of that repository, where the user sees them and can stop them.
_Avoid_: Setup hook, post-create script, setup script

**Repo picker**:
The list from which the user selects a repository: one open in a session, one on GitHub, or a new one.
_Avoid_: Project picker

**Branch picker**:
The list of the branches and pull requests of one repository. Its first rows are `New branch…`, `From issue…`, `Other repo…` and `Refresh list`. The user selects a branch, a pull request or one of these rows. `New branch…` asks for the name of a new branch, and `From issue…` starts from a GitHub issue. `Other repo…` opens the repo picker, and `Refresh list` gets a new list.
_Avoid_: Worktree picker

**Issue branch**:
The branch that `create --issue` makes or reuses for one GitHub issue. Its name is `fix/<number>-<words>` when the issue type is `Bug` or a label of the issue is in `issueBranch.fixLabels`, else `feat/<number>-<words>`. The words come from the issue title, without English stop words. `--branch` gives a different name. In the plugin, the `From issue…` row of the branch picker makes one.
_Avoid_: Ticket branch, issue worktree
