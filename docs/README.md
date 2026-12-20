# tern-worktrees

`tern-worktrees` shows git worktrees as Tern tabs. This page tells how the plugin works and why. Install is in the [README](https://github.com/riicodespretty/tern-worktrees/blob/main/README.md), and the terms are in the [glossary](GLOSSARY.md). Five pages tell the user how to use the plugin: [Usage](Usage.md), [Worktree variables](Worktree-variables.md), [Work with omp and ovnfs](Work-with-omp-and-ovnfs.md), the [Options file](Options-file.md) and the [Command line](Command-line.md). The [`ovnfs` and Tern facts](ovnfs-facts.md) record what `ovnfs`, Tern, omp, git and gh printed for ovnfs checkouts, the processes of a pane and the wait before the setup line. Agents read four more docs: the [issue tracker](agents/issue-tracker.md), the [domain docs](agents/domain.md), the [triage labels](agents/triage-labels.md) and the [architecture decision records](https://github.com/riicodespretty/tern-worktrees/tree/main/docs/adr).

## Why worktrees move from Orca to Tern

Before this plugin, Orca made the worktrees and showed each one in its own app. The user works in the terminal in Tern, so each worktree was in two apps, with two lists of open work. With this plugin, Tern opens each worktree as a tab in the session of its repository, and closing the tab asks to tear the worktree down. Agents use the same `tern-wt` CLI, so a worktree that an agent makes is a tab that the user sees.

A branch can still have an Orca worktree. When the user picks that branch, the plugin offers to relocate the worktree into the worktree root. After a relocation, Orca shows the previous path as missing. The plugin does not change the Orca data.

## Architecture

The design has three parts:

- `tern-wt`, a Bun and TypeScript CLI in `src/`, the single implementation. `src/` has one folder for each domain and `src/commands/<name>/` for each command. Each git and gh step runs in the CLI.
- The window half of the plugin, a thin UI over the CLI. Its entry file is `window.luau`, and its code is in the modules of `lib/` ([ADR-0016](adr/0016-window-modules-in-lib.md)). It opens the native pickers and prompts of Tern, turns each answer into a CLI call, and keeps each worktree tab matched to its worktree. The branch picker has the `From issue…` and `Refresh list` rows. The window half also keeps the worktree rows of the command palette, the worktree index, the worktree segment and the worktree widget current. It types the setup commands into a new worktree tab.
- The host half of the plugin, `host.luau`. It holds only the spawn filter. The filter gives the worktree variables to a new shell in a folder of the worktree index. The index lists the worktrees in the worktree root and the managed checkouts.

The agent skill and the Carly exports give agents the same CLI, so the user and the agents get the same behavior.

### The CLI

Each command prints one JSON object, and each failure has an error code. Help is the one exception. `tern-wt` with no arguments, `tern-wt help`, `tern-wt --help` and `tern-wt -h` print the list of commands. `tern-wt help <command>` and `tern-wt <command> --help` (or `-h`) print the arguments of one command. A help flag after `--` belongs to the command. Help prints plain text with exit 0, before the CLI reads the options file. `src/cli/usage.ts` holds the usage lines, and a test keeps them equal to the synopses in the skill. The window half reads the code to select its next step. For example, `worktree_exists_elsewhere` opens the Relocate picker. The CLI uses only `node:` built-in modules, so Bun runs it from source and Vitest tests the same files.

`list`, `repos`, `resolve` and `sessionForRepo`, which finds the repository session for the tab of `create`, examine at most 8 folders at the same time and keep the order of their input. The git reads of one folder run one after the other, so at most 8 of their git processes run at the same time.

`branches` lists the local branches and the branches on `origin`, each once, and the branch of each managed checkout that is not a local branch or a branch on `origin`, newest commit first. `branches --offline` reads only local refs: no fetch, no pull request list and no GitHub lookup of the default branch. The worktree rows use it, so most of their refreshes cost no network traffic.

`list`, `branches` and `resolve` call `ovnfs ls --json` one time and filter the list in the process. For a folder in a checkout, they look up the folder that ovnfs opened the checkout on before they call git, because git does not give the main checkout for a folder in a checkout. When `ovnfs ls` fails, the three commands fail with `ovnfs_failed` and do not skip the checkouts. They fail because a `list` answer with no checkout rows replaces the whole worktree index, and the tabs of the checkouts then lose their teardown picker.

`list` gives `checkoutRoot` from `ovnfs status --json`, which prints the mount folder also before the first checkout. When only `ovnfs status` fails, `list` still gives the checkouts, because a failed `list` stops the refresh of the index. Then `checkoutRoot` is the folder of the first checkout, or null with no checkout, and `warnings` gets `ovnfs status failed: <message>`.

To find if a folder is the top folder of a checkout, `checkoutAt` in `src/git/layout/layout.ts` compares the path that git prints with the real path of that folder. Git prints real paths, with each symbolic link resolved, so a folder path that goes through a symbolic link is not equal to the path that git prints.

`repoRoot` and `checkoutAt` read the git folders of a folder with one `git rev-parse` call, then apply the four rules of `mainCheckoutOf` in `src/git/layout/layout.ts`, in their order. The cause of each rule:

1. A bare repository has no work tree, so it has no main checkout. This also holds for a bare repository named `.git` and the folder that holds it, which `create --repo` accepted before.
2. A `.git` folder in the top folder is the common layout, and it costs one git call.
3. A linked worktree, or a folder in a git folder, has no work tree of the main checkout, so the name of its common git folder tells where the main checkout is.
4. The check of `git rev-parse --show-superproject-working-tree` keeps a submodule folder from becoming a repository, so its panes do not become repositories in the window.

A test of the `.git` name alone misses a main checkout that keeps its git folder elsewhere, as `git clone --separate-git-dir` makes it. It also gives the parent of an external git folder named `.git` as the main checkout. `create` refuses a new or relocated linked worktree of such a main checkout with `not_managed`. Git records no path from that worktree back to the main checkout, so `list` and `remove` could not find it. An ovnfs checkout keeps its git folder in the state folder of ovnfs. With `"checkout": "linked"`, a folder in a checkout thus resolves to the checkout as a repository of its own, and `create` refuses a linked worktree of it with `not_managed`.

### The links of the CLI and the skill

Tern 0.9.40 has no install hook, and the manifest has no field for a CLI or a skill. `tern plugin install` only copies the package into the plugin folder of Tern. Thus, each time the window half loads, it runs `tern-wt setup` from the plugin folder. `setup` links `~/.local/bin/tern-wt` and `~/.agents/skills/tern-worktrees`, the skill folder that omp and other agents read, to the real path of the package that it runs from. The user then installs with one command, with no checkout and no `ln -s`.

The window half loads when a window starts, and also when `tern plugin install`, `tern plugin reload` or a change in a linked plugin folder loads the plugin again in an open window. Tern runs `window_start` one time for each plugin in a window. A first install into an open window runs it for the new plugin, but a reload of the plugin, also from `tern plugin install --force`, does not run it again. A load has a budget of 50 ms, and Tern disables a plugin that goes over it until the next reload. Thus the load only starts a 0 ms timer, and the timer starts `setup`. The load does not start a process or wait for one.

`setup` runs at each load, so a second run must change nothing. When a link points at its target, `setup` keeps it, and the window half shows no toast. When `setup` makes or replaces a link, one `Linked tern-wt and the tern-worktrees skill` toast shows. `setup` checks each link and its parent folders before it changes anything, so a `path_conflict` keeps the machine as it was, and the toast is `Setup failed: <message>`. `setup` writes only in `~/.local/bin` and `~/.agents`, not in the plugin folder, so it does not cause Tern to load a linked plugin again. It does not remove the `~/.omp/agent/skills/tern-worktrees` link of earlier versions on its own: omp reads the two folders and de-duplicates skills that are the same. When the two copies are different, omp keeps the copy in `~/.omp/agent/skills` as `tern-worktrees`, loads the other as `agents/tern-worktrees`, and warns (seen on omp 19.4.8). Thus `setup` reports that link as `oldSkillLink` when it points to a `tern-worktrees` skill folder, or to a `tern-worktrees` folder that is gone. The window half then toasts the link and opens a picker with `Remove the old skill link` and `Keep it`. Remove runs `tern-wt setup --remove-old-skill-link`, which deletes the link and not its target. Keep writes the link path to the `keptOldSkillLink` key of `tern.kv`, so the next loads ask nothing. A canceled picker writes nothing, so the next load asks again.

Two windows can start at the same time, so two `setup` runs can make the same link. When `setup` cannot make a link because the link is there and points at the same target, the other run made it, and `setup` gives `kept`, not `path_conflict`.

### omp

omp makes worktrees too: pull request checkouts, `/wt` session worktrees and task sandboxes, all in one worktree root. When omp is installed, `tern-wt` uses that root, omp's default worktree root, usually `~/.omp/wt`, so the user has one folder for all worktrees, and omp lists the managed worktrees as its own. `TERN_WT_HOME` still wins, so the tests and the smoke test do not touch the real root. `src/omp/omp.ts` is the one module that runs omp.

omp does not print its root in `omp config list`, so `ompRootDir` in `src/config/paths/paths.ts` copies the rule of omp, last examined on omp 19.4.0: `$OMP_WORKTREE_DIR`, else the omp setting `worktree.base`, else `<data root>/wt`. The spaces at the two ends of each override do not count, a leading `~` becomes the home folder of the OS, a value that is still relative does not count, and the result is normalized without a trailing separator, so the window half can match path prefixes. The data root is `~/<PI_CONFIG_DIR or .omp>`, plus `profiles/<profile>` for the profile in `OMP_PROFILE`, or in `PI_PROFILE` when `OMP_PROFILE` is not set. On Linux and macOS, with the default agent folder, `$XDG_DATA_HOME/omp` (or `$XDG_DATA_HOME/omp/profiles/<profile>`) replaces it when that folder is on disk. The unit tests inject the env, the platform and the file check, and a check against the real omp in scratch home folders gave the same root for each case.

The root comes from `omp config list --json` run in `/`, so the omp settings of a project cannot move it. When omp is on disk but that command fails or prints no JSON object, the commands that need the root fail with `omp_failed`. A fallback to `~/.tern-wt/worktrees` can put new worktrees where omp does not see them, hide the managed worktrees from `list` and `remove`, and relocate an omp-owned worktree, so the CLI fails closed. `~/.tern-wt/worktrees` is the root only when no omp binary is on disk.

Clone mode comes from the same command run in the repository, so the omp settings of the project apply, and it applies for each root, `TERN_WT_HOME` included. When that run fails, `create` uses plain git and adds a warning. When omp 18.8.6 reads an invalid `.omp/config.yml`, it renames that file to `.omp/config.yml.broken-<id>`. Thus the `omp config list --json` run in the repository can change the repository. When ovnfs makes the worktrees, clone mode does not apply.

A worktree at `<root>/<repo>/<slug>` is a managed worktree. Each other worktree in the root is omp-owned: `create` opens it where it is, `list` does not show it, `branches` marks it with `owner: "omp"`, and `remove` refuses it with `not_managed`. `create` matches an omp-owned worktree by its branch. omp checks out pull request `<n>` on the branch `pr-<n>`, also for a pull request from the same repository, where `create --pr` targets the head branch. Thus, when no worktree has the head branch, `create` reuses the omp-owned worktree on `pr-<n>` when the git config key `branch.pr-<n>.ompPrHeadRef` that omp writes is not set or names the head branch.

When the main checkout has the branch, also the head branch of `create --pr`, `create` opens the main checkout where it is, with `owner: "main"`, `kind: null` and the status `reused`. `create` does not offer Relocate for the main checkout, also with `--relocate`. git cannot move the main working tree, and a move of the branch into a new worktree must first change the `HEAD` of the main checkout. The user did not ask for that change.

`omp worktree clear` deletes each git worktree and ovnfs checkout that omp sees as orphaned. It does so also without `--all`, and `--all` deletes the live ones too. It checks none of them for uncommitted changes. omp sees a live managed worktree as orphaned when git has `worktree.useRelativePaths=true`, or when the main checkout moved. The plugin cannot stop that, so the docs tell the user to run `omp worktree clear --dry-run` first.

In clone mode, `create` runs `omp worktree add`, and the new worktree starts with copies of the ignored files of the main checkout, for example `.env`. omp sets no upstream, so for a new branch `create` first runs `git branch`, which applies `branch.autoSetupMerge` as `git worktree add -b` does, then lets omp check out that branch. Thus `--new` gets the same upstream in the two modes. The teardown skips an ignored file with the bytes of the file at the same path in the main checkout. Files of different sizes are not the same. For files of one size, it compares the bytes in fixed-size chunks, and stops at the first difference, so a large artifact does not load into memory. A rebuilt relocation uses plain `git worktree add`, because it copies the ignored files of the first worktree, and a clone puts the copies of the main checkout there first.

When ovnfs makes the worktrees (`"checkout": "auto"` and `ovnfs` found), `create` lists the checkouts with `ovnfs ls --json` before it reads the repository. For a `--repo` folder in a checkout, `create` uses the folder that ovnfs opened the checkout on. For a new worktree, `create` resolves the start commit with `git rev-parse` in the main checkout and runs `ovnfs new <main> --name <repo>-<slug> --rev <commit>`. ovnfs 0.13.1 refuses a name with a character that is not in `[a-z0-9._-]`, so `checkoutName` makes the name lowercase and makes each such character `-`. `managedCheckouts` compares the `<repo>-` prefix in that form too.

Then `create` runs `git switch` in the checkout with the start point, so `branch.autoSetupMerge` gives the branch the upstream that `git worktree add -b` gives. A plain `git switch -c <branch>` from the detached commit sets no upstream.

When that step or `gh pr checkout` fails, `create` removes the checkout with `ovnfs rm --force <name>`. When that removal fails too, `create` keeps the code of the failed step. Its message gets the ovnfs message and ends with `run create again to finish it, or remove <path>`. The checkout stays with a detached `HEAD`, and the next `create` of the branch finishes it. `create` runs no `git branch` in the main checkout, so no branch of the checkout shows there.

Before it opens a checkout, `create` reuses a managed checkout that has its `HEAD` on the branch. It gives `path_conflict` when a different checkout has the name, because the name maps `feature/x`, `feature-x` and `Feature-X` to one name, and ovnfs names are unique across folders. A failed `ovnfs ls` or `ovnfs new` gives `ovnfs_failed`, with no linked worktree as a fallback, so a user does not get a mix of worktree types without a message.

A managed checkout with the name and a detached `HEAD` is one that an earlier `create` left, because that `create` stopped before its branch step. `create` finishes such a checkout with the branch step and opens no new checkout. When that checkout has work to lose, `create` gives `dirty_worktree` and changes nothing. Ignored files do not count, because the checkout keeps them. When the branch step fails, `create` keeps the checkout, because it was there before.

A new checkout is also detached between `ovnfs new` and its branch step. A second `create` of the branch must not finish it in that gap. Thus `create` holds a lock from the lookup of the checkout to the end of its branch step. The lock is the file `<name>.lock` in the folder `locks` of `$TERN_WT_HOME`, or of `~/.tern-wt` when `TERN_WT_HOME` is not set. `create` makes that folder and the tern-wt folder with mode 700 when they are not there. A different user could make, move or remove a lock in a folder that this user does not own or that the group or other users can write to, for example in a shared `/tmp`. With the same access to the tern-wt folder, that user could replace `locks` with a different lock folder. Thus `create` gives `path_conflict` with the folder as `path` when one of the two is such a folder or is not a folder. The tern-wt folder can be a symbolic link to a folder of this user. `create` reads each link of that path one time, and holds the lock in the folder that the path goes to. Thus a link that changes after the check does not move the lock. `create` does not accept a link as the lock folder. It does not examine the folders above the tern-wt folder, and it reads the mode of a folder, not an access control list. Before `create` or Relocate adds a linked worktree in the tern-wt folder, it also makes that folder with mode 700 when it is not there. `clone` does the same for a clone root in the tern-wt folder. Else git makes it as a missing parent folder with the default mode of the process, which can let the group write to it. The user id comes from `process.getuid`, which needs no entry in the password file. The file system errors `ENOTDIR`, `EACCES`, `ENOENT` and `ELOOP` on one of the two paths give the same `path_conflict`: a parent of the path is a file, a parent folder denies access to this user, a symbolic link goes to nothing, or symbolic links make a loop. The lock holds the process id of the `create`, then the start time of that process as `ps -o lstart=` gives it. `create` writes that text to a file of its own in the same folder, then links the lock file to that file. Thus no reader sees a lock without its whole text, and the link fails while a lock is on disk. While the process that the lock names runs with the start time that the lock records, a second `create` of the checkout gives `path_conflict` with the lock file as `path`. A process of a different user counts too, because `ps` reads its start time. A lock is stale when no process has its process id, or when the process with that id has a different start time, because the system gave the id to a new process. The next `create` moves a stale lock aside one time, and removes it only when it still holds the text that `create` read. A different text is the lock of a `create` that got the stale lock first, so the next `create` puts that lock back and gives `path_conflict`. When a third `create` links its lock before that put-back, the put-back fails, and the next `create` also gives `path_conflict` with the lock file as `path`. When the stale lock that `create` tried to remove is there again with the same text, `create` gives `path_conflict` with the lock file as `path`, and does not remove that lock again. When its branch step ends, `create` removes the lock only when the lock still holds its own text, and does nothing when the lock file is gone. Without the lock, the first `create` can fail its own branch step and remove the checkout that the second one reported.

One limit stays. The move of a stale lock can take away the live lock of a second `create` that got the stale lock a moment before. When a third `create` links its lock in that moment, the second and the third `create` each hold the checkout. This needs a lock that a stopped `create` left, and three `create` runs of one branch at the same time.

A checkout has the refs of the time when ovnfs opened it. Before it finishes a checkout, `create` runs the guard of work to lose, which runs `git fetch --prune origin` in the git folder of the checkout, not in the main checkout. When that fetch fails, the remote-tracking refs of the checkout stay as they are. `create` then copies the start ref of the main checkout into the checkout with `git fetch`. Thus the branch starts at the commit that a new checkout gets. A local branch of the checkout gets the commit of the main checkout, also when that is not a fast-forward. `create` first refuses a checkout with commits that only that checkout holds, so the copy cannot overwrite them.

When the main checkout holds the commit of a remote-tracking ref of the checkout, that ref gets the commit of the main checkout, also when that is not a fast-forward. An example is a force push of the branch. A remote-tracking ref of `origin` gets the same copy after a fetch of the guard that did not fail, because the ref then holds what `origin` holds. Examples are a branch that `origin` moved after the fetch of the main checkout, and a fetch of the main checkout that failed. The branch then starts at the commit of the main checkout, as in a new checkout, and `origin` keeps the newer commit. Each other remote-tracking ref moves only by a fast-forward: a ref of `origin` after a fetch that failed, and a ref of a different remote. The guard does not count a commit that a remote-tracking ref of the checkout holds after its fetch, so a forced copy of such a ref could drop that commit with no `dirty_worktree`. When such a ref holds a commit that the main checkout does not hold, git refuses the copy and `create` gives `git_failed`. Each other failure of the copy gives the git error as it is.

The message of that refusal gets `<ref> of the checkout holds <commit>, which <ref> of the main checkout does not hold: push that commit, then remove <path>`. It does not tell the user to run `create` again, because a second `create` gets the same refusal. It names the push first. While a remote-tracking ref of the checkout holds that commit after the fetch of the guard, `remove` does not count it as work to lose, so `remove` with no `--force` deletes it. `create` reads the commit from git, not from the git message.

When the checkout has a local branch of the name, `create` switches to that branch. It fast-forwards the branch to the start commit when the branch is behind it. When the branch has commits that the start commit does not hold, `create` keeps the branch as it is, and each commit stays on it. It then adds the warning `branch <branch> not moved to <start>: its tip <commit> has commits that <start> does not hold`, so the user knows that the branch is not at the start. A `--new` branch is a new name, so `create` first deletes such a stale local branch and starts the branch at the start commit. For a fork pull request, `gh pr checkout` gets the commits, and `create` copies no ref.

When ovnfs opens a checkout with `--rev`, the submodule folders of the checkout are empty and not initialized (fact `ovnfs-submodules` in [ovnfs-facts.md](ovnfs-facts.md)). The `git submodule update --init --recursive` that `create` runs for each new worktree initializes them at each depth.

`remove` first runs its busy check and its own guard of work to lose, then tears down a managed checkout with `ovnfs rm --force <name>`. A checkout has a git folder of its own. Thus its commits, its tags and its stash entries stay only in the checkout until a push, and `ovnfs rm` deletes them with the checkout. The guard of a checkout thus also counts each commit that only the checkout holds, as `unpushed <commit>`. The guard reads the remote-tracking tips of the checkout, then runs `git fetch --prune origin` in the git folder of the checkout, not in the main checkout. It gives the tips that it read before the fetch to `git rev-list --stdin`. A commit counts when it is in the history of the `HEAD`, a branch, a tag or one of those tips, no remote-tracking branch of the checkout holds it after the fetch, and the object store of the main checkout does not have it. Thus a commit that only a branch that `origin` deleted held counts too, also after a squash merge of that branch, and `remove` gives `dirty_worktree` until `--force`. When the fetch fails, the remote-tracking branches stay as they are. They also stay when the fetch refspecs of `origin` in the checkout do not write them, for example in a clone of one branch. Thus the finish of a left checkout sets a remote-tracking start ref to the commit of the main checkout when the main checkout holds the commit of that ref. It also sets the ref when the fetch did not fail and a fetch refspec of `origin` has that ref as its destination. A refspec that starts with `^` keeps refs out of a fetch, so with such a refspec the finish reads no ref as written. Else a commit that only that ref holds stops the finish with the hint to push it. The guard also counts each stash entry, as `stash <commit>`. A linked worktree shares the git folder of the main checkout, so its stash and its tags stay. `remove` copies no commit into the main checkout, so the user selects what to do with that work, for example a push.

The guard drops each commit and each stash entry that the main checkout holds. Two reads of the main checkout give that list. `git cat-file --batch-check` reads the commits on its standard input and tells which ones the object store has, so the length of the list does not change the command line. `git rev-list --glob=refs/remotes/ovnfs --not --exclude=refs/remotes/ovnfs/* --all` lists the commits that only the ovnfs remotes hold. The checkout opened as a copy of the main checkout, so it starts with the stash entries and the local branches of the main checkout. A test of the refs of the main checkout counts each of them once the main checkout drops a stash entry, amends a branch or moves a branch on. A commit object of the main checkout that no ref holds is not work of the checkout: the main checkout made it or got it. The one exception is a commit that only the `refs/remotes/ovnfs/` refs of the main checkout hold, for example after `git fetch --all`, because `ovnfs rm` removes the `ovnfs/<name>` remote and its refs. A commit counts as held only while the object store of the main checkout still has it. After `git gc` prunes it there, for example a dropped stash entry, the checkout holds the only copy, and the guard counts it.

The merge check of the teardown policy runs in the checkout, before `ovnfs rm`. The commits that it tests are there, and its `git fetch` then runs in the checkout, not in the main checkout. The check reads the default branch in the main checkout. The fallback of that read is the current branch, and in the checkout the current branch is the branch that the check tests. The policy deletes the local branch of the main checkout only when the HEAD commit of the checkout holds the tip of that branch. Thus a commit that the main checkout made on the branch after the open stays. The delete first checks that `refs/heads/<branch>` still points at the tip that the policy tested. A branch that moved stays, with the warning `branch <branch> not deleted: it moved during the teardown`. The delete then runs `git branch -D -- <branch>` in the main checkout. git refuses a branch that a worktree, a paused `git rebase` or a `git bisect` holds, and the branch then stays with the text of git as the warning. `git branch -D` also removes the `branch.<branch>.*` settings. With `worktree+branch`, the delete runs also when the branch holds a commit that only the checkout and that branch held. `tern-wt` writes nothing else to the main checkout, and `ovnfs rm` removes its own `ovnfs/<name>` remote there (fact `rm-force-folder` in [ovnfs-facts.md](ovnfs-facts.md)). `remove` looks up a checkout only for a path that is not in the worktree root, so a broken ovnfs does not stop the teardown of a linked worktree.

The guard of work to lose lists ignored files with `git ls-files -z --others --ignored --exclude-standard --directory`. git then gives an ignored folder as one `<folder>/` entry and does not open it, so git does not read the files in `node_modules`. `ignoredEntries` drops each entry with a path segment in the built-in list of build, install and tool output, or in the `rebuildable` list of the repository. It reads each other folder entry, skips each name in those lists in it, and gives a nested repository, or a folder that it cannot read, as one entry. Thus a file below a folder that the guard cannot read blocks as that folder entry. For a folder that is not ignored but holds only ignored files, git gives those files and then the folder. `ignoredEntries` drops a folder entry that holds other entries of that git output, so the folder is not read again. git before 2.32 does not look into a folder that is not ignored and misses those files. The submodule check uses `git ls-tree --format`, so the CLI needs git 2.36.

omp clones the files of the main checkout, also the `.git` file of each submodule. That file holds a relative path, for example `gitdir: ../../.git/modules/<name>`. In a linked worktree, `.git` is a file, so the path goes to no git folder: `git status` fails in the worktree and in the submodule, and `git submodule update` fails. Thus `create` reads the submodule paths from the `.gitmodules` files, at each depth, and finds each `.git` file that points to no git folder. It runs git for each `.gitmodules` file in the top folder of the worktree, because git fails in a folder with a broken `.git` file. It first copies `.git/modules` of the main checkout to `modules` in the git folder of the worktree, copy-on-write where the file system can. Only after that copy succeeds, it deletes the broken `.git` files. `git submodule update --init --recursive` then finds the git folder of each submodule, writes a correct `.git` file, and checks out the recorded commit. When the copy fails, `create` keeps the `.git` files, adds the warning `submodule repair failed: <error>`, and still runs `git submodule update`. `git submodule update` does not clone into a folder that has files. To get an empty folder, `create` must delete the files that the clone mode gives. `git submodule absorbgitdirs` needs a git folder that works. A copy of the git folders needs no fetch, and the files of the clone, also the ignored build output, stay. In plain git mode, no `.git` file is broken, so this step changes nothing.

### Issue branches

`create --issue` reads the issue with `gh issue view --json number,title,labels,issueType,state`, which needs gh 2.94.0.

`create` selects the branch after the fetch of `origin`, so it sees a branch that a teammate pushed to `origin` in the last minutes. `--suggest` does not fetch. A related branch can also be the branch that the HEAD of a managed checkout is on, and the name of the checkout does not count. `create` reads the `ternIssue` setting of that branch from the git config of the checkout. When git cannot read the `ternIssue` of a related branch, `create` gives `git_failed`.

`create` writes `ternIssue` with `git -C <worktree> config`. For a linked worktree, this command writes the config of the main checkout, which the worktrees share. A checkout has a config file of its own (fact `ternissue-config-isolation` in [ovnfs-facts.md](ovnfs-facts.md)), so the main checkout stays untouched, and `ovnfs rm` deletes the setting with the checkout.

The CLI has the `issue-ref` command. Thus the window half needs no copy of the reference parser in Luau.

### Worktree rows

The window half knows each repository from the `cwd` of a pane. With `tern.command`, it registers one Tern command in the `Worktrees` group for each branch and each open pull request of that repository. A row runs `tern-wt create`, as the branch picker does. Its `available` hook only reads tables: the row shows when the `cwd` of the active pane belongs to its repository. A branch that goes away keeps its command, and `available` hides it. Tern ranks the rows, and the plugin sets only their titles.

Two types of refresh keep the rows current:

- A local refresh runs `tern-wt branches --offline`. It keeps the pull request rows of the last network refresh.
- A network refresh runs `tern-wt branches`, which fetches `origin` and lists the open pull requests. A trigger gets a network refresh, not a local one, when the last network refresh of that repository is older than `git.auto_fetch_minutes`. A press of the hotkey counts as a network refresh. The window half reads that Tern setting at each trigger. With 0, no trigger starts a network refresh. When the pull request list fails, the rows keep the earlier pull request rows.

The rows and the branch picker share one `branches` answer for each repository root, the branch picker cache. Each answer registers the rows, also the answer of a press of the hotkey. Thus the pull request rows also update after each open of the branch picker, also with `git.auto_fetch_minutes` 0.

These events start a refresh:

- The start of the window, for each repository open in a session.
- Focus on a pane.
- A change of the `cwd` of the active pane.
- The `command_finished` event, when a shell command in a pane ends.
- The `agent_finished` event, when an agent in a pane ends its turn.
- A create or remove that succeeds, from the plugin or from the Carly exports. It refreshes only the repository of its worktree.

One `branches` for each repository runs at a time, for the rows and the branch picker together. A trigger during a run queues one more run. When a run gives no answer in 120 s, the timeout of each CLI call, the next trigger starts a new run.

### Native pickers and prompts

Each picker, prompt and confirmation of the plugin is a native dialog of Tern: `cx:pick` for a list, and `cx:prompt` for a line of text. The two open over the pane with the focus.

In the 0.1.0 release (tag `0.1.0`), the plugin showed its own dialog in a floating block. Tern gives the plugin an incorrect id for a pane with an id generation above `0xfff`: for a pane of generation `0x106d`, the plugin API sees `0x6d`. With that id, the float of the custom dialog failed, and the dialog split the pane. The incorrect id is a bug in Tern. `cx:pick` and `cx:prompt` work from such a pane. Tern 0.7.1 added them. The minimum Tern for the plugin is 0.9.40, the version of `types/tern.d.luau`. The window half calls `tern.chrome.widget` and listens to the `agent_finished` event, which earlier versions do not have, so on such a Tern the window half fails to load.

A native dialog gives its answer through its `Awaitable`. The `:next` callback gets the answer, an error text and a new `cx`. In `lib/ui.luau`, `choose` wraps `cx:pick` and `prompt_text` wraps `cx:prompt`. When their callback gets a nil `cx`, it returns immediately, as the callback of `cli` does. When their callback gets an error, it shows the `Picker failed` or `Prompt failed` toast with the error, then gives the error to the next step.

Escape gives nil. Enter on an empty prompt gives `""`, and the plugin reads it as Escape. Tern keeps the state of an open dialog, so the plugin keeps no record of it and installs no CSS.

`cx:pick` filters on the label of each item only, not on its dim text (`detail`). Thus a pull request item of the branch picker has its branch in its label: `#<n> <title> · <branch>`. A query with part of the branch name then finds the item. The `worktree` text of a branch with a worktree is dim text, so a query for `worktree` does not find that branch.

`New branch…` opens a prompt for the name. `cx:prompt` checks nothing while the user types, so the CLI checks the name on Enter. When `create` refuses the name with `bad_args`, a toast tells why, and the prompt opens again with the typed name.

`From issue…` in the branch picker and `New worktree from issue` in the palette (`plugin.tern-worktrees.from-issue`) open an issue prompt. The window half reads the clipboard with `pbpaste` through `tern.process.run`. `pbpaste` is a macOS command, and on a system without it `tern.process.run` raises an error, so no prompt opens. The clipboard text fills that prompt only when it holds an issue URL. When the clipboard read fails or is empty, or its text is longer than 200 bytes or has more than one line, the prompt opens with no `issue-ref` call. The window half gives the clipboard text and the text of the issue prompt to `issue-ref --stdin` on standard input, with the `stdin` field of `tern.process.run`. Thus no text of the clipboard goes on the command line of `issue-ref`, where `ps` shows it. When `issue-ref` fails on the clipboard text, the prompt opens with no value and no toast. The picker filter cannot intercept pasted URLs, so the issue entry point is a prompt. The plugin first calls `create --issue --suggest`, then opens a second prompt with the suggested branch name before it makes the worktree. A pull request URL uses the pull request flow.

For a different repository, the plugin uses the open repository session with a matching `origin`, else offers `Clone <owner>/<repo>` through the clone flow. The CLI uses a `--repo` folder of that repository, else the clone `<cloneRoot>/<owner>/<repo>`, and clones nothing on its own. Its `not_cloned` error carries the clone `path`, and the name with owner of the repository in `repo`.

The native picker has no keys of its own for an item. Thus Tear down has no `⌫` key and Force delete has no `⌘⌫` key: the user selects the item and presses Enter. In the pickers that open when a worktree tab closes, Keep worktree is the first item, so Enter keeps the worktree. The custom dialog of a closed tab opened without the focus, but the native picker gets the focus. Thus a key that the user types for a pane goes to the picker, and a typed letter can hide Keep worktree.

### Pickers and sessions

When the hotkey runs, the window half sends the working directory of each pane to `tern-wt resolve`, which gives the repository root of each one. For a pane in an ovnfs checkout, the root is that of the folder that ovnfs opened the checkout on. The branch picker opens for the repository of the pane with the focus. When that pane has no working directory, the window half uses the `cwd` of its agent from `cx.agents:list()`, else the first known working directory of a different pane in its tab. It reads that directory one time, at the press, and also sends it to `resolve` when no pane of the list has it. When that directory is in no repository, the picker uses the repository of the current session: the root of the first pane, in pane order, of its tabs. When the session has no repository, the repo picker opens. The `New worktree from issue` command uses the same repository rule. A window start and a `create` answer send only the directories of the panes to `resolve`. The worktree rows keep their own check, which reads only tables: the `cwd` of the active pane. When `resolve` fails, the picker still opens. When the root of a repository is unknown, that repository matches no session.

A new worktree tab opens in the repository session, or in a new session when the repository has none. The window half looks at all the panes in the tabs of each session, not only the first pane. It selects the repository session in this order:

1. A session with a pane in the main checkout of the repository: the repository root or a folder in it. A folder of a linked worktree in the index does not count, also when that worktree is in the folder of the main checkout.
2. A session with the name of the repository, which is the name of the folder of the repository root.
3. A session with a pane in the repository, for example in a linked worktree.

When two sessions have the same position in this order, the oldest session (the lowest session id) gets the tab, also when the other session is the current session. Thus, when the first tab of a session is in a linked worktree of the repository and a different session has the main checkout, the different session gets the tab. The window half does not change the other session. After a reload of the plugin, a repository can get a second session: see the parked panes below.

When `create` answers, the window half runs `resolve` again before it opens the tab. This applies to each create: from the branch picker, a worktree row, Relocate, New branch and the Carly `create` export. Thus a repository session that opened after the window started gets the tab, and the window half makes no second session for its repository.

When the user presses the hotkey again before a picker opens, the newest press wins: the `resolve` and `branches` calls of the older presses end with no picker, so one picker opens, and no picker opens after the user closes it. A press during a `Refresh list` wins in the same way: the refresh then opens no picker.

### The branch picker cache

`tern-wt branches` fetches `origin`, lists the open pull requests and asks GitHub for the default branch. On one real repository it ran for 9.6 s, against 0.1 s for `branches --offline` and 0.05 s for `resolve`. A branch picker that waits for it opens 9.6 s after the hotkey. Thus the window half keeps the last `branches` answer of each repository root, the branch picker cache. The worktree rows use the same answer. The first open of a branch picker in a window waits for an online `branches` answer and keeps it. An answer of `branches --offline` from the worktree rows does not open the picker, because it has no pull requests. When the cache has an online answer, also one from a background trigger of the rows, each open shows it at once, and runs `branches` again in the background, with the fetch and the GitHub calls, at each open. Its answer is in the next open. A picker that is open cannot change: `cx:pick` gets its items when it opens and has no call that updates them, also in Tern 0.9.40. Thus `Refresh list` closes the picker and opens it again from a new answer.

Thus toasts tell the user what the picker waits for, as `Loading GitHub repos…` does for the GitHub repo browser. The first open shows `Loading branches…` while it waits. Tern 0.9.40 gives a plugin no call that closes a toast, and a toast with no text still shows as a toast with only its icon. Each toast goes away after some seconds, and a new toast replaces the toast that shows. Thus, when the first answer comes, the toast `Branches loaded` replaces `Loading branches…`. A subsequent open that starts the background `branches` shows `Refreshing branches…`. When that run ends, one more toast compares the items that the picker shows for the cached and the new answer: their ids, labels, dim text and groups. When the items are different, the toast is `Branches changed: select Refresh list`, else `Branches refreshed: no changes`. A run that opened the picker again for `Refresh list` shows `Branches refreshed` when the items changed. A failed run shows the error toast `Branch refresh failed: <cause>`. Each toast has its text in the title, because Tern cuts off the narrow second line of a toast.

When the items of the cache answer are different from the items of the shown picker, `Refresh list` opens the picker with that answer and runs nothing. Else it joins an online run in flight, which then shows the toasts, and the run after it loses its toasts. With no online run in flight, it starts one, or queues it after an offline run. The online answer opens the picker again. A failed run opens it again with the cache answer, after `Branch refresh failed: <cause>`. Only a run with toasts opens a waiting picker, so a background run after a run with no answer opens none.

Each repository root has at most one `branches` at a time, for the cache and the worktree rows together, the first one included. A request during a run runs one more after it, so an answer that started before a change does not stay in the cache. That second run is online when one of the requests during the run is online. A press of the hotkey while the first `branches` runs starts no second one: the answer opens the picker of the latest press. A first press while an online background run of the rows runs joins that run: `Loading branches…` shows at once, and the answer of that run opens the picker with `Branches loaded`. A press during a background run starts no run and shows no toast, and the toast at the end of that run shows one time. When that run is an offline refresh, the online run after it shows the two toasts. A failed background run keeps the cache. A failed first open shows its error, and the next open waits for `branches` again. When the pull request list fails, `branches` still succeeds, with no pull requests, `prsFailed: true` and a `pr list failed:` warning. The cache reads `prsFailed`, not the warning, and then keeps its pull requests for the picker and the worktree rows. The toast compares the items after that.

Tern can give the callback of a `tern.process.run` no `cx`, and `cli` then drops the answer. A run with no answer after 120 s, the timeout of each CLI call, then gets no answer at all. Without a bound, a first run with no answer makes each subsequent press open no picker, and a background run with no answer stops each refresh of the cache and of the worktree rows, until the plugin reloads. Thus a press or a trigger after that time starts a new run, and the window half ignores a late answer of the expired run. The worktree index has the same bound for `list --all`.

After a create or a teardown, the cache of the repository of its worktree refreshes as a background trigger of the worktree rows: with `branches --offline`, or with `branches` when `git.auto_fetch_minutes` is due. For a teardown, `remove` gives that repository in `repo`. These refreshes show no toasts, because the user did not press the hotkey for them. Local refs are sufficient for the `worktree` text. `--offline` gives no pull requests, so the cache keeps the pull requests and the default branch of its last online answer. A pull request that opened after that answer shows only after the next online `branches`. Until the refresh answers, the picker can show a branch with no `worktree` text that has a worktree at this time, or the reverse. A selection in a picker from the cache still works, because `create` reads the branch again: it opens the current worktree of the branch, or makes one. A branch that is gone since gets the error of `create`.

The cache is in the memory of the window, not in `tern.kv`. A reload of the plugin or a new window waits for `branches` one time. A cache in `tern.kv` can save that one wait, but each window writes the same key, so each read must check the shape and merge with the other windows, as the worktree index does. Also, the answer of a window that closed days before then shows at once.

### Close interception

A tab is a worktree tab when one of its panes is in a managed worktree. The window half keeps a map from each tab to its managed worktrees. It updates the map when a tab or pane opens, when a working directory changes, when a pane gets focus, and after each `list --all` answer. Tern fires no `tab_created` or `pane_created` for a tab that comes from the daemon: a restored tab, or a tab that a different window opened in the same session. Such a tab becomes a worktree tab when one of its panes gets focus. Tern has no event for a window that gets focus from the system. A pane is in a managed worktree when the worktree index has an entry with the owner `tern` for its working directory: the longest path in the index that holds that directory. The owner comes from the CLI. `list --all` gives the `owner` of each worktree, and `create` gives the `owner` of the worktree that it opens. A managed checkout comes from `list --all` and `create` with the owner `tern` and the `kind` `checkout`. The window half reads no `.git` file and tells the owner of a worktree only from the index. Thus a pane in an omp-owned worktree, for example `<root>/12-abc1234/src` or a task sandbox at `<root>/t<hash>/m`, is not in a managed worktree. Each path test of the window half expands a leading `~` in the folder of a pane, as the spawn filter does. An omp-owned worktree that `create` opens is not in the map, so the close of its tab opens no picker. An entry with no owner, for example from an earlier version of the plugin, is not managed until the next `list --all` answer. The picker opens only when the folder of the worktree is on disk, so an entry of a worktree that a different tool deleted opens no picker.

A tab that the plugin did not open, for example a tab from `tern-wt create` in a shell, can be in a worktree that is not in the index. Here an unknown folder is a folder of the worktree root or of the checkout root that has no index entry. When a tab or pane opens in an unknown folder, a working directory changes to one, or a pane in one gets focus, the window half requests a `list --all`. The answer makes the tab a worktree tab. The update of the map after a `list --all` answer requests no `list --all`. Else a pane in `<root>/<repo>`, which is not a worktree, can start a new `list --all` each 2 s. A pane in a checkout that `tern-wt` does not manage, for example the checkout of an agent, starts at most one `list --all` for each event, as a pane in `<root>/<repo>` does. The window half does not test the `<repo>-<slug>` name of a checkout, because that rule belongs to the CLI.

From each `tern-wt list --all` answer, the window half reads the root from the `root` field, removes a trailing `/`, and keeps the last root in `tern.kv`. At load it cannot wait for the CLI, so it starts from the kept root. Without a kept root, it has no root until the first answer. The root is a rule of the CLI, so `TERN_WT_HOME` and `~/.tern-wt/worktrees` do not occur in the window half. Without a root, a path in the worktree root shows in full, not as `…/worktrees/<path>`, and a change of working directory requests no `list --all`. When `list` fails, for example with `omp_failed`, the window half keeps the root that it has.

From each `list --all` answer, the window half also reads the checkout root from `checkoutRoot`, removes a trailing `/`, and keeps it in `tern.kv` with the key `checkoutRoot`. `list` gives the mount folder that `ovnfs status --json` prints, which ovnfs prints also before the first checkout. When `ovnfs status` fails, `list` gives the folder of the first checkout, or null with no checkout. Thus `checkoutRoot` is null when ovnfs checkouts are off, or when `ovnfs status` fails before the first checkout. When an answer has `checkoutRoot` null, the window half deletes the kept value. A failed `list` keeps it.

Two paths catch the close of a worktree tab:

- The `close_tab` and `close_pane` overrides catch the close keys before the tab closes. `close_pane` catches only the last pane of a tab. The picker reads `Closing worktree tab · <path>` and lists Keep worktree, then Tear down. The tab closes after Keep worktree, or after the teardown succeeds. Escape cancels: the tab and the worktree stay. When the picker gives an error, the window half counts it as Keep worktree, so the tab can always close.
- The `tab_closed` event catches the other closes in the window, for example the tab bar or the tab menu. At that time the tab is closed, so the picker reads `Worktree tab closed · <path>`, with the same two items. Escape keeps the worktree.

When a close starts its first picker, the window half runs `tern-wt config` before that picker opens. The Tear down item shows the teardown policy of the answer as its detail, for example `removes worktree, deletes branch if merged`. When the index entry of the worktree has the `kind` `checkout`, the Tear down item shows the text of `CHECKOUT_POLICY`, for example `removes worktree, deletes branch in main checkout if merged`. This is because `ovnfs rm` removes the branch of a checkout with the checkout, and the policy changes only a branch of that name in the main checkout. An entry with no `kind`, from an earlier version, counts as a linked worktree. The window half runs `config` for each close and keeps no copy of the policy, because an earlier copy can show a kept branch when the policy deletes the branch. When `config` fails, Tear down has no detail line, and a teardown then fails with `config_invalid`.

A tab with panes in two or more worktrees gets one picker for each worktree, one after the other.

`tern close <block>` on the only pane of a worktree tab closes the tab, and the window half shows no picker (seen on Tern 0.8.0, with a second tab open). A close of the tab in the window that does not go through the close keys, for example `tern ctl tab close`, opens the `Worktree tab closed` picker. After `tern close`, the worktree stays on disk until `tern-wt remove` tears it down.

A tab that shares its worktree with a different open tab closes with no picker. `tern-wt remove` removes the worktree before it closes the tabs, so an agent teardown shows no picker.

`tern-wt remove` reads each block in the worktree with `tern process <block> --json` before it removes the worktree, parked panes included. A block is idle when it runs no program, or when its program is a shell at its prompt that started no process. A shell is at its prompt when it has no foreground process, or when it holds its own terminal. `remove` lists the processes that such a shell started with `pgrep -l -P <pid>`. Thus a job in the background, for example `npm run dev &`, makes the block busy, and `busy_tabs` names that process by its `name` and `pid`. Each process in `busy_tabs` holds only these two fields. A failed `pgrep` gives `tern_failed`. This gives the one unwanted `busy_tabs`: a prompt theme that starts a helper process, for example `gitstatusd`, makes an idle shell busy, and `--close-busy-tabs` passes it. Each other block, also a program with no foreground process, gives `busy_tabs`. Tern sets `TERN_PANE` to the block id in each pane that its daemon starts, also in a pane that runs an agent. `remove` reads the block of `$TERN_PANE` as each other block, with one change: a shell is also at its prompt when this `tern-wt remove` is its foreground process, and the process of this `tern-wt remove` is not a job of that shell. Thus an agent that runs `remove` in its own pane gets `busy_tabs`. With `--close-busy-tabs`, `remove` does not read that block. In each mode it keeps that block open with the warning `block <id> not closed: it runs this tern-wt remove`, because a close ends the run before the teardown policy and before it prints its result. On Tern 0.9.40, `tern process` exits 1 for a block that is not a terminal, for example a browser, and `tern ls --json` gives such a block an empty `program`. Thus `remove` reads only the blocks with a `program`, and still closes the others. A block that closes between `tern ls` and `tern process` gives `tern_failed`, and a second `remove` then passes. The Tear down picker passes `--keep-tab` and makes no such check, also not for the other panes of the worktree, in this session or in other sessions.

Tern can park a pane: the pane goes out of its tab, and its program goes on in the deck of the session. A parked pane has no tab. A parked pane in a worktree counts as a pane of a different tab. Thus, a park that closes the last tab of a worktree opens no picker.

A worktree can have one or more parked panes and no pane in a tab. When the user opens a worktree of this type, the window half calls `unpark` on the first parked pane. The window half puts that pane in a tab of the session of the repository, with the name of the branch:

- When that session has a tab, the window half switches to the session and moves the pane to a new tab.
- When that session has no tab, because all of its panes are parked, the window half switches to the session, opens a tab, deals the pane into it and closes the shell of that tab.
- When no session of the repository is open, the window half first makes that session, deals the pane into its first tab and closes the shell that the new session started.

The window half finds the session of a repository from the folders of the panes in its tabs. A parked pane has no session in the pane list of Tern, so the window half keeps the repository of a session when all of its panes become parked. It loses that record when it loads again, for example after `tern plugin reload`. When it then opens the worktree, and all the panes of the session of the repository are parked, it makes a second session for the repository. When a move fails, the window half parks the pane again and opens a new tab.

When a teardown fails, an error toast gives the cause in its title, `Teardown failed: <cause>`, with no second line. The title wraps, so a long cause stays readable. For a worktree with work to lose, the cause lists at most 10 files. The hard-to-rebuild files get the first positions in the 10, and the changes fill the positions that are left. The cause gives the changes first, then the hard-to-rebuild files, then `and <n> more` for the files that it does not show. In the message of a different error, the folder name replaces the path of the worktree: a full path in the worktree root is so long that the error after it does not fit in the toast or the picker.

A picker then lists Retry, then Force delete. Its placeholder is the title of the toast, `Teardown failed: <cause>`, so the user sees the cause while they select, also after the toast goes. The placeholder does not name the worktree: the tab and the picker before it name the worktree, and a short cause fits in the placeholder in full. Escape keeps the worktree, and after the close keys it also keeps the tab. Tear down and Force delete are the two steps of a removal: Tear down stops when the worktree has work to lose, and only Force delete discards that work. For a checkout, the Force delete detail reads `discards uncommitted work and unpushed commits`. Tear down, Retry and Force delete each show a `Deleting worktree <branch>…` toast while `remove` runs, because a teardown can run for seconds and the tab stays open until it ends.

### The worktree index

The worktree index lists each worktree in the worktree root, managed and omp-owned, and each managed checkout, by its path. Each entry gives the main checkout, the branch, the number of changed files, the owner and the `kind` of its worktree: `linked` or `checkout`. It comes from `tern-wt list --all`: `--all` adds the omp-owned worktrees, and each worktree in the output has its `owner`, its `kind` and its number of `changed` files. The window half keeps the index in `tern.kv`, with the key `worktreeIndex`. The host half and each window read that key. After each `list --all` answer, the window half also updates its map of worktree tabs from the index.

When git cannot count the changes of one worktree, for example because a submodule has a broken `.git` file, `list` still gives that worktree. Its count does not include the submodules, or is 0 when that count also fails, and `warnings` names the worktree with the git error. Thus one broken worktree does not stop the update of the index. The window half reads only `root`, `checkoutRoot` and `worktrees`.

Three writes change the index:

- A `list --all` result replaces the whole index. A `list --all` runs when the window starts. A refresh runs `list --all` when the `cwd` of a pane moves to an unknown folder (see [Close interception](#close-interception)), when a tab or pane opens in one, and when a pane in one gets focus. A refresh also runs it when a pane in an indexed worktree gets focus, ends a shell command, or holds an agent that ends its turn. At most one `list --all` runs at a time, and a refresh starts at most one in each 2 s. A refresh request in that gap waits, and a timer runs it one time at the end of the gap. When a `list --all` gives no answer in 120 s, the timeout of each CLI call, the next refresh starts a new one, and the window half drops the late answer of the first one. The new index keeps the value of this window for each entry that this window set or deleted at or after the start of that `list --all`.
- When `create` answers, the window half sets the entry of the worktree, with the `owner` and the `kind` from the `create` answer, before it opens the tab, so the first shell of the tab gets the worktree variables. An answer with the owner `main` sets no entry: the main checkout is not in the worktree root, and its shells must not get the worktree variables or the worktree segment. Thus the tab of the main checkout is not a worktree tab, and its close opens no teardown picker.
- A teardown that succeeds deletes the entry, also from the Carly `remove` export. It deletes the entry of the `removed` path of the answer and the entry of the path that the window passed to `remove`. `remove` gives `removed` as a real path, and `list` gives the path of a checkout as ovnfs prints it, so the two are not the same when the ovnfs mount is behind a symbolic link.

Each window writes the same key. Thus `set_entry` reads `tern.kv` again and changes only its one entry, so a window keeps the entries of the other windows.

### The spawn filter

`host.luau` holds one handler, the `spawn` filter. Tern runs it before a shell pane starts and waits 50 ms for it, so the filter runs no process and calls no CLI.

It reads the worktree index from `tern.kv`, expands a leading `~` in the `cwd` of the shell, and selects the longest path in the index that holds that `cwd`. It then gives the shell `TERN_WT_PATH`, `TERN_WT_MAIN` and `TERN_WT_BRANCH`. A worktree with a detached `HEAD` gets no `TERN_WT_BRANCH`. When `tern.kv` has no index, when no path matches, or when the filter raises an error, it returns nil, and the shell starts with no change. Tern gives the filter `spec.args` and `spec.env` as read-only tables, which `table.clone` refuses, so the filter copies them field by field.

### The worktree segment and the worktree widget

`tern.chrome.status` gives the worktree segment of the pane with the focus: the branch, plus ` · <n>` when the worktree has `n` changed files. A worktree with a detached `HEAD` shows `detached`. The tone applies to the full segment: muted when the worktree has no changed files, and the warning tone when it has one or more. The formatter reads only the worktree index. It expands a leading `~` in the folder of the pane, as the spawn filter does. A formatter that runs for more than 4 ms fails, and Tern pauses it for 5 s or more. A formatter cannot call `tern.chrome.refresh`. Tern keeps the segments that a formatter gave, so after an index write that changes a segment, the window half calls `tern.chrome.refresh` one time. A change to a segment is a new or a removed worktree, or a different branch or number of changed files. A click on the segment runs the `New worktree tab` command, as the hotkey does: it opens the branch picker of the repository of the pane with the focus, else the session's first repository, else the repo picker.

`tern.chrome.widget("worktree", …)` offers the worktree widget, `tern-worktrees/worktree` in the bar's editor. Its `render` gives the view of the segment, from the same `worktree_view`: the text, the branch icon, the tone and the command. `render` gets nil when no pane has the focus, and then shows nothing. A plugin cannot put a widget in the bar, so the user adds it. The plugin keeps the segment too, because in Tern 0.9.40 segments show only in the Plugin segments widget, and only while the user's bar holds it. The `tern.chrome.refresh` after an index write that changes a segment also drops the cached widget views.

### Setup commands

The options file lists the setup commands in the `setup` key, by the name with owner of a repository. `create` reads them only for a new worktree, with the status `created`, and only when the URL of `origin` names a GitHub repository. It joins the commands into one line with `&&` between them. The output gives that line in `setup.line`. Two paths type the line into the shell of the new worktree tab:

- When `create` opens the tab, it waits a maximum of 30 s for the shell prompt with `tern wait <block> --until prompt`, then types the line with `tern run`. `setup.typed` is true when `create` typed the line.
- The plugin runs `create --no-tab` and opens the tab itself. `type_setup` then reads `at_prompt` of the new shell pane each 200 ms, for a maximum of 30 s, and types the line with `cx:run`. The Carly `create` export replies only after the plugin types the line or gives up, so `setup.typed` and the warnings tell the agent the result.

When the tab was open before, when no tab opens, when the tab holds no new shell (the plugin moved a parked pane of the worktree into it), or when no prompt shows in 30 s, the line does not run. A warning of `create` or a toast of the plugin tells why. The commands run in the shell of the tab, where the user sees them and can stop them.

On Tern 0.9.40, the prompt wait of `create` stopped in less than 0.1 s, also with a prompt theme and the native prompt on ([fact `W1`](ovnfs-facts.md#the-prompt-wait-w1)). Thus the hang that the fork `flosrn/tern-worktrees` saw on Tern 0.9.16 did not occur.

The `Created worktree` or `Reused worktree` toast shows when the tab opens, before the plugin types the setup line. When the setup line cannot run, a `Setup not run: …` toast then replaces it and stays.

The options file, not a file in the repository, lists the `rebuildable` segments, so a branch cannot make teardown delete its own files. `remove` reads `origin` once, for these segments and for the merge check.

## Development

[CONTRIBUTING.md](https://github.com/riicodespretty/tern-worktrees/blob/main/CONTRIBUTING.md) tells a contributor the setup, the gates and the rules. The tests have two layers. A white-box test in `src/<dir>/test/` calls the code in the test process, and the white-box tests alone keep coverage and the mutation score at 100. A black-box test in `test/` starts `bin/tern-wt` as a process and imports no module of `src/`.

The gates are `vp check`, `vp run check:luau`, `vp run test:luau`, `vp run lint:prose` and `vp test --coverage`, with coverage at 100%. `vp run test.mutation` runs the mutation tests on the white-box tests. It isolates `HOME`, the Tern config folder and the Tern daemon socket, so no mutant touches the real machine. `vp run smoke` tests the CLI against a Tern session daemon of its own, with its own config folder and socket, so it does not touch the Tern that you use. The tests, the mutation run and the smoke test set `TERN_WT_OVNFS` to a missing file or to the fake `ovnfs`, so no test runs the real ovnfs. The one exception is the opt-in step of the smoke test below.

A test passes each seam as a parameter, with the real implementation as its default, and uses no test double. A black-box test in `test/` awaits the operation or a signal of a real process, for example a FIFO that the process opens, and uses no fake timer and no fixed sleep: the lint rule `vitest/no-restricted-vi-methods` rejects a fake timer in a black-box test and in a `*.test-utils.ts` file of `test/`. A white-box test in `src/<dir>/test/` can use a fake timer.

The smoke test gives its clone a GitHub URL for `origin`, so the options file gives the clone setup commands. `GIT_ALLOW_PROTOCOL` makes the fetch of that URL fail at once, and `create` then uses the `origin/feature/x` of the clone. Before `remove`, the smoke test sets `origin` back to the bare repository, so `remove` runs no `gh`.

With `TERN_WT_SMOKE_OVNFS=1` and `ovnfs` on `PATH`, `vp run smoke` also runs one step against the real ovnfs. Without `ovnfs` on `PATH`, it prints `ovnfs not found: the real-ovnfs step did not run` and skips the step. The step starts an `ovnfs serve` of its own, with its state and its mount in the scratch folder, so it does not touch your checkouts. It opens a checkout of a repository with a submodule through `create --issue`, with the fake `gh`. It checks that `ternIssue` is in the checkout and not in the main checkout, and that the submodule is initialized. It checks that `list --all` gives the checkout and a `checkoutRoot` that holds it. It checks that `remove` refuses a commit that only the checkout holds. It checks that `remove --force` removes the checkout and its `ovnfs/<name>` remote. At the end it runs `ovnfs stop` for its own state. When a mount stays, the step fails, prints the command that cleans it up, and keeps the scratch folder. Do not run the step in an agent sandbox, because the sandbox blocks reads in the mount and the `umount` call.

The fake `tern` of the CLI tests prints an idle `zsh` for `tern process` unless `process-<block>.json` in `FAKE_TERN_DIR` gives a sample. The samples in `src/commands/remove/test/remove.test-utils.ts` and `src/commands/remove/test/remove-tabs-programs.test.ts` copy the ones that `docs/ovnfs-facts.md` records from Tern 0.9.40. `vp run smoke` runs `remove` against a real Tern.

`vp run test:luau` runs the Luau tests in `test/luau/` with [lune](https://github.com/lune-org/lune). The tests load `window.luau` and `host.luau` without changes, with the fake `tern` in `test/luau/stub.luau`. `test/luau/stub_load.luau` gives each loaded file a `require` that resolves a path relative to that file, as Tern does, so `window.luau` loads its modules of `lib/`. Thus, Tern is not necessary for these tests. `vp run check:luau` also checks the types of these tests. Lune is necessary for the types of the `@lune/*` modules.

The plugin and the CLI meet at the fixtures in `test/fixtures/contract/`. `argv.json` holds the arguments of each call that the plugin makes. Each other `<name>.json` file is the answer of one real CLI call: a TS test makes it through `main`, and the Luau tests give it to the plugin. The Luau tests compare the arguments that the plugin sends with `argv.json`, and `src/cli/test/cli.test.ts` runs each list of arguments through `main` and fails on `bad_args`. Thus, when only one side changes the name of a flag, a test fails.

The fake `tern` copies these behaviors of Tern, which no test on a live Tern examined: `layout:focus` does not switch the session. `layout:unpark` puts a parked pane only into a tab of the current session. `layout:move_to_new_tab` refuses a parked pane. `sessions:switch` gives the focus to the first pane of the first tab of the new session when the pane with the focus is not in that session. The `close_tab` command gives the focus to the first pane of the first tab of the current session. `close_tab` runs `tab_closed` before it returns. When a plugin runs the `close_tab` command, Tern does not run the `close_tab` override again.

The fake `tern.kv.set` stores a JSON copy of the value, as Tern does, so two windows that share `kv` do not share a table.

Homebrew has only lune 0.10.5. Install lune 0.11.0 from the `v0.11.0` release of `lune-org/lune`. Unzip the asset for your platform. Put the `lune` binary on your `PATH`.

`vp run check:luau` downloads `types/tern.d.luau` from the `v1.0.0` tag of `stencil-hq/tern` when the file is missing. The file is not in the repository. To get it again, delete it. The minimum Tern of the plugin is 0.9.40.

Tern loads a linked plugin again when a file in its folder changes. Each load drops each pending `cx:pick` and `cx:prompt`: its callback does not run, so the step that waits on it does not start. Thus the plugin code and the Luau tests write no file into the plugin folder. `vp run test.mutation` writes `.stryker-tmp/` and `reports/` in the repository, so a Tern window that has this repository as a linked plugin loads the plugin again and again during a mutation run. For a live test during a mutation run, link a copy of the repository without `.stryker-tmp/` and `reports/`.

A git command that writes in the `.git` folder of the checkout also loads the plugin again, for example the `git fetch` of an online `branches`. A load drops the state of the window half, also the run of `branches` that a press waits for. Thus a window that links this checkout opens no branch picker for this repository: `Loading branches…` shows, then nothing. The branch pickers of other repositories still open. To work on this repository from Tern, link a copy of the checkout, or install the plugin with `tern plugin install`.

To run the plugin from a checkout, link it with `tern plugin link <checkout>`. The plugin then loads from the checkout, so `setup` points the two links at the checkout. After a subsequent `tern plugin install`, the load of the installed copy points the links back at it.

`vp run lint:prose` runs vale from `@vvago/vale`. The install script of that package downloads the vale binary from the GitHub API with no token, and shared CI runners hit the limit for calls with no token, so the install failed with HTTP 403. `patches/@vvago%2Fvale@3.24.0.patch` sends `GITHUB_TOKEN` with that download when it is set, and the setup action gives each CI job its token. A vale update needs a new patch: run `bun patch @vvago/vale`, make the same change, and run `bun patch --commit node_modules/@vvago/vale`.

The pre-commit hook runs the fast check, and no test: `vp staged` runs `stylua` on the staged Luau files, `vale` on the staged Markdown and TypeScript files, and `vp check --fix` (format, lint and type check). A failed step stops the commit. CI runs the tests, each job for one event:

| Job | Runs for |
| --- | --- |
| `ci` | A pull request into `develop`, a push to `hotfix/**`, and a manual run (`workflow_dispatch`) of a `hotfix/**` branch. It runs the gates. |
| `Mutation shard (N)` and `Mutation testing` | A push to `develop`, and a manual run of a branch other than `wiki-sync`, `release/**` and `hotfix/**`. |
| `Release gate` or `Pull request gate` | Each run. It waits for `ci` and `Mutation testing`, and then gives the result for the branch. |

The gate job has 2 names. A push run and a manual run give the check `Release gate`. A pull request run gives the check `Pull request gate`.

GitHub counts a skipped job as green, also for a check that a ruleset needs. Thus the gate job has no condition that skips it: it runs on each run of `ci.yml`, also when a job that it waits for failed, and one step gives the result. For a pull request the step reads the head branch of the pull request:

- `release/**`: no test runs. The step reads the commit where the release branch left `develop` (`git merge-base HEAD origin/develop`). `scripts/release-paths.sh` fails when the branch changed a file after that commit, other than a `*.md` file and `plugin.toml`. Then `scripts/release-gate.sh` waits for each run of `ci.yml` on `develop` for that commit that did not finish. When it finds no run and no `Mutation testing` check run, it looks again at an interval of 10 s, at most 12 times. It passes only when the newest `Mutation testing` check run of that commit that did not skip is green.
- `hotfix/**`: the gate passes only when the `ci` job of the same run is green. A hotfix starts from `main`, so no mutation run of `develop` holds its commits.
- `wiki-sync`: `scripts/release-paths.sh` passes only when the branch changed only files in `docs/` after it left `main`.
- Each other branch, for a push or a manual run: the gate passes only when the `Mutation testing` job of the same run is green. Thus a pull request from `develop` into `main` needs a green mutation run of its head, and a manual run does not turn a red gate into a green one.
- Each other branch, for a pull request into `develop`: the gate passes only when the `ci` job of the same run is green.

A pull request into `develop` runs the gate too, with the name `Pull request gate`. Thus a commit that only a pull request into `develop` tested has no `Release gate` check, and a pull request from a feature branch into `main` cannot merge. The limit: a manual run of a feature branch gives a `Release gate` check from the mutation run of that manual run. Only a `release/**`, `hotfix/**`, `develop` or `wiki-sync` branch goes into `main`, and the reviewer checks the head branch.

A run of `ci.yml` for a pushed commit does not stop the run of an earlier commit, so each commit of `develop` gets its own mutation result.

### Mutation shards

CI splits the mutation run into 15 shard jobs, and the `Mutation testing` job is green only when each shard is green ([ADR-0015](adr/0015-mutation-shards-by-measured-directory-time.md)). Each shard names directories of `src/`, and the shards are balanced with trial runs on CI. The time of a shard is the mean of its job seconds over all runs with the same globs, 3 to 6 runs for each shard:

| Shard | Directories | Mutants | Mean job seconds |
| --- | --- | --- | --- |
| 1 | `src/core/proc/`, `src/git/submodules/gitlinks/` | 76 | 177 |
| 2 | `src/config/*.ts`, `src/commands/setup/`, `src/cli/` | 488 | 200 |
| 3 | `src/git/layout/` | 84 | 212 |
| 4 | `src/commands/remove/` | 389 | 207 |
| 5 | `src/ovnfs/` | 381 | 180 |
| 6 | `src/commands/create/place/add/`, `src/git/commits/` | 249 | 223 |
| 7 | `src/commands/create/place/*.ts`, `src/tern/` | 254 | 206 |
| 8 | `src/commands/create/*.ts`, `src/worktree/own-commits/` | 248 | 255 |
| 9 | `src/config/paths/`, `src/commands/branches/` | 350 | 198 |
| 10 | `src/core/repo-ref/`, `src/omp/` | 163 | 236 |
| 11 | `src/git/*.ts` | 151 | 180 |
| 12 | `src/git/worktrees/`, and `list`, `clone`, `config`, `issue-ref`, `new-repo`, `resolve` and `repos` of `src/commands/` | 365 | 202 |
| 13 | `src/worktree/*.ts` | 175 | 227 |
| 14 | `src/github/` | 399 | 196 |
| 15 | `src/git/submodules/*.ts`, `src/core/*.ts` | 110 | 188 |

The shards hold 3882 mutants together, the total of a full run. The tests kill each of them, and no mutant gets a timeout. The means of the table are 177 to 255 s, a ratio of 1.44. With only the 3 runs of this layout, the means are 169 to 257 s, a ratio of 1.52. In one run, the largest shard job was 1.6 to 2.4 times the smallest.

Before commit `938f6f0`, 21 mutants made a synchronous endless loop, and each one waited 30 s for the `timeoutMS` of Stryker. Since then, data limits each such loop, so the mutant gives an incorrect result and a test fails. When a mutant ends as `Timeout`, limit its loop by data. Do not lower `timeoutMS`.

The speed of the GitHub runner changes the time of a shard. The same tests of one shard ran for 42 to 81 s in the dry run of 6 runs. Thus the mean of 3 runs still has an error of about 10%, and a limit of 1.5 on such means cannot tell a balanced layout from an unbalanced one.

A mutant of `src/core/proc/proc.ts` stopped the test runner, and the shard of that file alone ran for 241 to 295 s. Commit `b390a97` changed the code so that each of its mutants fails a test. Since then, no mutant ends as a runtime error. ADR-0015 holds the history of the layouts and the moved and split files.

An estimate of the time of a shard was incorrect 2 times, for 2 causes:

- The time of a file depends on the other files of its shard. Stryker runs the tests of the whole shard for a static mutant, for example a mutant of a constant at the top of a module. Thus a probe of one file, or the `duration` values of a different layout, do not give the time of a file in a new layout.
- The same shard has a different time in each run, and its longest job can be 2 times its shortest. Thus one run cannot rank 2 layouts that are close.

To change the shard list in `.github/workflows/ci.yml`:

1. Put each source file in exactly one shard. A glob has the form `src/<dir>/*.ts` or `src/<dir>/**/*.ts`, with no single file, no line range and no negation.
2. A new directory of `src/` is in no shard until `ci.yml` names it, and `test/ci/mutation-shards.test.ts` then fails. Add the directory to the shard with the smallest mean in the last runs.
3. Keep apart the directories that are slow together: `src/worktree/*.ts` and `src/core/*.ts`, `src/github/` and `src/config/paths/`, and `src/config/*.ts` and `src/config/paths/`.
4. To balance the shards again, put the candidate matrix on 3 branches `ci-probe/<name>-run1` to `ci-probe/<name>-run3`.
5. Start one run on each branch with `gh workflow run ci.yml --ref <branch>`.
6. To split a directory between shards, move some of its files into a new subdirectory on these branches.
7. For each shard, get the mean of its job seconds over all runs with the same globs, at least 3.
8. Move a directory from the shard with the largest mean to the shard with the smallest mean.
9. Move it only when the larger mean is more than about 15% above the smaller.
10. Do not use counts of mutants or the `duration` values of a different layout.
11. When a mutant ends as `Timeout`, limit its loop by data so that a test fails. Do not lower `timeoutMS`.
12. Delete the branches `ci-probe/<name>-run1` to `ci-probe/<name>-run3` after the last run.

### Media

The screenshots and GIFs in `docs/assets/` come from an isolated Tern window in the dark theme, with demo repositories. To make them again, pick a scratch folder `$S` in `$TMPDIR`. Then set these variables to folders in it:

```sh
export HOME=$S/home TERN_WT_HOME=$S/home
export TERN_CONFIG_DIR=$S/config TERN_DAEMON_SOCKET=$S/d.sock
export OVNFS_STATE=$S/ostate OVNFS_MOUNT=$S/home/checkouts
```

`$S/config/settings.json` sets the dark theme and adds the worktree widget to the widget bar:

```json
{
  "theme": "Dark",
  "material": "Solid",
  "new_blocks": "Shell",
  "widgets": [
    { "id": "cwd" },
    { "id": "git" },
    { "id": "tern-worktrees/worktree" },
    { "id": "spacer" },
    { "id": "size" }
  ]
}
```

Tern gives the plugin the data folder `$S/config/plugin-data/tern-worktrees`. The options file `$S/config/plugin-data/tern-worktrees/config.json` sets `checkout` to `linked`, because macOS refused each read of the scratch `ovnfs` mount with `Operation not permitted`. The pictures thus show linked worktrees.

The demo repository is `$S/home/code/app`. Its `origin` is a local bare repository at `$S/remotes/app.git`. These commands make the two:

```sh
git init -q --bare -b main $S/remotes/app.git
R=$S/home/code/app && git init -q -b main $R && cd $R
mkdir -p src
printf '# app\n\nA small storefront used in the tern-worktrees demo.\n' > README.md
printf '{\n  "name": "app",\n  "version": "1.4.0",\n  "type": "module"\n}\n' > package.json
printf 'node_modules/\n.env\n' > .gitignore
printf 'export const checkout = (cart) => cart.total;\n' > src/checkout.js
printf 'export const login = (next) => next ?? "/";\n' > src/login.js
git add -A && git commit -qm "Initial storefront"
printf 'export const formatPrice = (n) => `$${n.toFixed(2)}`;\n' > src/price.js
git add -A && git commit -qm "Add price formatting"
git remote add origin $S/remotes/app.git && git push -q -u origin main
mk() { git switch -q -c "$1" main; printf '%s\n' "$3" >> "$2"; git add -A; git commit -qm "$4"; git push -q -u origin "$1"; git switch -q main; }
mk feat/checkout-flow src/checkout.js 'export const steps = ["cart", "address", "pay"];' "Add checkout steps"
mk fix/login-redirect src/login.js 'export const safeNext = (n) => (n?.startsWith("/") ? n : "/");' "Keep login redirects on site"
mk docs/quick-start README.md '## Quick start' "Add a quick start"
mk feat/dark-mode src/theme.js 'export const theme = "dark";' "Add a dark theme"
mk chore/update-deps package.json '' "Update dependencies"
git branch -D -q feat/dark-mode chore/update-deps docs/quick-start
```

Its local branches are then `main`, `feat/checkout-flow` and `fix/login-redirect`, and `origin` also has `chore/update-deps`, `docs/quick-start` and `feat/dark-mode`. The branch picker lists these six branches. Its list shows seven rows at a time, so the screenshot shows the first three branches and the GIF shows the other three. A linked checkout loads the plugin again on each write in its `.git` folder or its working tree. Thus link a copy of the plugin, not this checkout. Then start the window from `$S/shots`:

```sh
mkdir -p $S/plugin && git archive HEAD | tar -x -C $S/plugin
cd $S/shots && tern --control $S/ctl.sock $S/home/code/app &
tern plugin link $S/plugin
```

Drive the window with `tern ctl --control $S/ctl.sock`. First, `key Escape` closes the welcome card, and `click "button.btn.sm.mdl-cancel"` presses Done on the macOS permissions card. These steps then make the pictures:

- `key Meta+Shift+w` opens the branch picker. `key ArrowDown` nine times selects `feat/dark-mode`, the last branch. Then `key Escape`, `key Meta+Shift+w`, `type "checkout"` and `key Enter` open the worktree tab of `feat/checkout-flow`.
- Change two files in the worktree tab, then run a command there, for example `run "git status --short"`. When the command ends, the worktree widget shows the number of changed files.
- `key Meta+Alt+w` closes the worktree tab. `key ArrowDown`, then `key Enter`, selects `Tear down`.
- `shot <name>` writes `target/shots/tern/live/<name>.png` in `$S/shots`, the folder that the window started from. The picture is 2560 by 1600 pixels for a window of 1280 by 800 points.

`hero.gif` has five frames: the main checkout, the branch picker, the branch picker at its last branch, the filtered picker and the new worktree tab. `teardown.gif` has four frames: the worktree tab, the teardown picker, the selected `Tear down` row and the toast. Name the frames `hero-1.png` to `hero-5.png` and `teardown-1.png` to `teardown-4.png`. Then build each GIF at one frame each second:

```sh
ffmpeg -y -framerate 1 -i hero-%d.png \
  -vf "scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse" \
  -loop 0 hero.gif
```

When a GIF is 4 MB or larger, build it again with `scale=960:-1`.

### Releases

The repository uses git flow, with [git-flow-next](https://git-flow.sh/) (`brew install git-flow-next`):

| Branch | Holds |
| --- | --- |
| `main` | The released code. This is the default branch, so `tern plugin install` gets it. |
| `develop` | The next release. A pull request for a change goes into `develop`. |
| `release/<version>` | One release, from `develop`. |
| `hotfix/<version>` | One fix of a release, from `main`. |

A release or a hotfix goes into `main` with a merge commit, and `main` then merges back into `develop`. The tag is the bare version, for example `0.1.0`, with no `v` prefix. The committed `.gitflow` file holds the settings: the branch names, the prefixes, merge commits on finish, and a push after finish. The first `git flow` command in a clone asks to copy `.gitflow` into the local configuration, and `git flow config sync` copies it again.

`main` and `develop` accept a change only through a pull request. A pull request into `develop` merges with the `squash` or `rebase` method and needs a green `ci` check. A pull request into `main` merges with a merge commit, and needs a green `Release gate` check on a head that contains the head of `main`. A check counts for the commit it ran on, so the push of the release or hotfix branch gives the check of its pull request. Thus a release starts only from a `develop` commit with a green mutation run, and a hotfix goes into `main` only with a green `ci` run of its head. The ruleset `develop` lets the `admin` and `maintain` roles bypass its rules, so that `git flow release finish` can push the merge of `main` into `develop`. The ruleset `main` has no bypass.

To make a release:

1. Start the release branch from `develop`: `git flow release start 0.2.0`.
2. Set `version` in `plugin.toml` to the new version.
3. Add the entry of the new version at the top of `CHANGELOG.md`: `## [0.2.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.2.0 "<date>")`.
4. Commit with the subject `chore(release): 🔖 0.2.0`. Push the branch with `git push -u origin release/0.2.0`.
5. Open the pull request into `main` with `gh pr create --base main --head release/0.2.0 --fill`. When the checks are green, merge it with `gh pr merge --merge`.
6. Finish: `git checkout main && git pull`, then `git flow release finish 0.2.0 -m 0.2.0`. The merge of the pull request put the release in `main`, so the finish adds no commit to `main`. It tags the merge commit of the pull request `0.2.0`, merges `main` back into `develop`, deletes the release branch, and pushes `develop` and the tag.
7. Publish the GitHub release with the notes of the changelog entry: `gh release create 0.2.0 --verify-tag --title 0.2.0 --notes-file <notes>`.

A release branch changes only `*.md` files and `plugin.toml`. A fix that a release needs goes into `develop` first, through a pull request. Then merge `develop` into the release branch. The gate then reads the mutation run of the new `develop` commit, and it waits for that run when the run did not start.

A hotfix uses the same steps with `git flow hotfix start` and `git flow hotfix finish`. Its branch starts from `main`. Each push of a hotfix branch runs `ci`, and `Release gate` passes only when that `ci` job is green.

The wiki publishes from `main`, so a wiki edit comes back as a pull request into `main` from the `wiki-sync` branch. A push with the workflow token starts no workflow, so after each create or update of the pull request, `wiki-pull.yml` starts `ci.yml` on `wiki-sync` with `gh workflow run`. On `wiki-sync`, each job skips, but `Release gate` runs. It passes when the branch changed only `docs/`, so the pull request can merge without a test run. The next finish merges it into `develop`.
