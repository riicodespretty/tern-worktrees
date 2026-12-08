# Work with omp and ovnfs

## omp

When omp is on `PATH` and `TERN_WT_HOME` is not set, `tern-wt` shares omp's default worktree root, usually `~/.omp/wt`. It resolves the root as omp does (last examined on omp 19.4.0): `$OMP_WORKTREE_DIR`, else the omp setting `worktree.base`, else the `wt` folder of the omp data folder. omp removes the spaces at the two ends of each override, a leading `~` becomes the home folder, and a value that is still relative does not count. The omp data folder is `~/.omp`, or `~/$PI_CONFIG_DIR`, with `profiles/<profile>` added for the profile in `OMP_PROFILE` or `PI_PROFILE`. On Linux and macOS, `$XDG_DATA_HOME/omp` replaces it when that folder is on disk (`$XDG_DATA_HOME/omp/profiles/<profile>` for a profile). `tern-wt` reads the omp settings with `omp config list --json` run in `/`, so the omp settings of a project do not move the root.

- A managed worktree in the root is at `<root>/<repo>/<slug>`, two levels below the root, where `<repo>` is the folder name of the main checkout.
- Each other worktree in the root is omp-owned, for example the `<n>-<hash>` folder of a pull request checkout or the folder of a `/wt` session. `list` shows omp-owned worktrees only with `--all`, `branches` marks them with `owner: "omp"`, `create` opens them where they are, and `remove` refuses them with `not_managed`.
- `create` finds an omp-owned worktree by its branch. omp checks out each pull request on the branch `pr-<n>`, so `create --pr <n>` reuses that checkout. For a pull request from the same repository, it does so when no worktree has the head branch and the git config key `branch.pr-<n>.ompPrHeadRef` that omp writes, when set, names that head branch.

When omp is on disk but `omp config list --json` fails in `/`, the worktree root is unknown, so `create`, `remove`, `list` and `branches` fail with `omp_failed` rather than use a different root. `tern-wt` uses `~/.tern-wt/worktrees` only when no omp binary is on disk.

Clone mode applies when omp is installed, also when `TERN_WT_HOME` is set: when the omp setting `worktree.clone` is true in the repository, the omp settings of the project included, `create` makes each new worktree with `omp worktree add`. A rebuilt relocation uses plain git. The new worktree starts as a copy-on-write clone of the main checkout, with its ignored files, for example `.env` and `node_modules`. The clone also copies the `.git` file of each submodule, and that file then points to no git folder. `create` deletes each of these files, copies the submodule git folders of the main checkout into the git folder of the new worktree, and runs `git submodule update`. Thus git works in each submodule, each submodule is at the commit that the branch records, and the files of the clone stay. A new branch gets the same upstream as with plain `git worktree add -b`. When the clone falls back to a plain checkout, the omp message shows in `warnings`. When `omp config list --json` fails in the repository, `create` uses plain git and adds a warning. When omp 18.8.6 reads an invalid `.omp/config.yml` of the repository, it renames that file to `.omp/config.yml.broken-<id>`. Thus the `omp config list --json` run of `create` can change the repository.

When ovnfs makes the worktrees, clone mode does not apply. A new worktree then starts as a checkout at the start commit, with the ignored files of the main checkout. See [ovnfs](#ovnfs).

`omp worktree clear` deletes each git worktree and ovnfs checkout that omp sees as orphaned. It does so also without `--all`, and `--all` deletes the live ones too. omp can see a live managed worktree as orphaned, for example when git has `worktree.useRelativePaths=true` or when you moved the main checkout. Run `omp worktree clear --dry-run` first. Check its list before you run `omp worktree clear`.

## ovnfs

ovnfs opens copy-on-write checkouts of a folder. When the `ovnfs` binary is on `PATH`, or `TERN_WT_OVNFS` names it, and the options file has `"checkout": "auto"`, `create` makes each new managed worktree a checkout of the main checkout.

The checkout has the name `<repo>-<slug>` and is in the ovnfs mount folder, for example `~/checkouts/<repo>-<slug>`. The name is lowercase, and each character other than a letter, a digit, `.`, `_` and `-` becomes `-`, because ovnfs refuses those characters. Thus the branch `Feat/Upper` of `MyApp` gets the checkout `myapp-feat-upper`. The tracked files of the checkout start at the start commit. Its ignored files, for example `.env` and `node_modules`, are copies of those of the main checkout.

`create` runs `ovnfs new <main checkout> --name <repo>-<slug> --rev <commit>`. Then it runs `git switch -c <branch> origin/<default>` for a new branch, `git switch --track -c <branch> origin/<branch>` for a branch only on `origin`, or `git switch <branch>` for a local branch. For a pull request from a fork, it runs `gh pr checkout <n> --branch pr-<n>` in the checkout. When that step fails, `create` removes the checkout with `ovnfs rm --force <name>`. When that removal fails too, `create` gives the error of the step with the ovnfs message added, and the checkout stays.

`create` writes no branch, no commit and no file into the main checkout. While the checkout is open, ovnfs adds the git remote `ovnfs/<name>` to the main checkout.

`list`, `branches` and `create` give `kind: "checkout"` and `owner: "tern"` for a managed checkout. `list` gives `checkoutRoot`, the folder that holds the checkouts. `create` reuses the managed checkout that is on the branch you ask for. A branch that a linked worktree or the main checkout holds still opens there, and Relocate makes a linked worktree. `tern-wt` does not change omp-owned worktrees: an omp-owned worktree of the branch still opens where it is, with no checkout.

A managed checkout has the name `<repo>-<slug>`, and ovnfs opened it on the main checkout. `create` reuses only a managed checkout. A checkout that an agent or omp opened is not managed. When a checkout of a different folder or of a different branch has the name, `create` gives `path_conflict`. `list` and `branches` show the managed checkouts and no other checkout, and `remove` refuses each other checkout with `not_managed`.

A managed checkout with a detached `HEAD` and that name is one that an earlier `create` can keep on disk when it stops before its branch step. `create` finishes that checkout when it has no work to lose, and gives `dirty_worktree` when it has work to lose.

When ovnfs checkouts are on and `ovnfs ls` fails, `list`, `branches` and `resolve` fail with `ovnfs_failed` rather than hide the managed checkouts. When only `ovnfs status` fails, `list` still answers: its `checkoutRoot` is the folder of the first checkout, or null with no checkout, and it adds the warning `ovnfs status failed: <message>`. For a folder in a checkout, `resolve`, `branches --repo`, `list --repo` and the session of a new worktree tab use the folder that ovnfs opened the checkout on.

When ovnfs fails, `create` gives `ovnfs_failed` with the ovnfs message and makes no linked worktree as a fallback. To make linked worktrees, set `"checkout": "linked"`. Then no command starts an ovnfs process. A checkout that `tern-wt` made before then stays on disk. `create` does not reuse it, `list` and `branches` do not show it, and `remove` refuses it with `not_managed`. Set `"checkout": "auto"` again to reuse it, list it or tear it down.

Commits stay in the checkout until you push them. A stash entry and a tag also stay only in the checkout. Tear down stops with `dirty_worktree` for each commit that only the checkout holds, shown as `unpushed <commit>`. Such a commit is in the history of the `HEAD`, a branch or a tag of the checkout. It is not in the history of a remote-tracking branch, or of a local branch or tag of the main checkout. Tear down also stops for each stash entry of the checkout, shown as `stash <commit>`. Push the work first, or select Force delete.

A teardown first checks for busy tabs and for work to lose. Then it runs `ovnfs rm --force <name>`, closes the tabs, and applies the teardown policy.

The policy deletes the local branch of that name in the main checkout only when the main checkout has that branch and the HEAD commit of the checkout contains its tip. Else the branch stays, with the warning `branch <branch> not deleted: the main checkout has commits on it that the checkout does not hold`. When the main checkout has no branch of that name, the branch was only in the checkout, and `ovnfs rm` removed it. With `worktree+branch`, the policy deletes the branch of the main checkout also when that branch holds a commit that no other ref holds. `tern-wt` writes nothing else to the main checkout, also with Force delete. `ovnfs rm` removes its own `ovnfs/<name>` remote from the main checkout.

Agents use `ovnfs new` directly for a temporary copy with no tab. `tern-wt` does not list or remove that copy.
