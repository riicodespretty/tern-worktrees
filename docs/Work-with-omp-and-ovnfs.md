# Work with omp and ovnfs

## omp

### Worktree root

The worktree root depends on `TERN_WT_HOME` and omp:

- With `TERN_WT_HOME` set, the root is `$TERN_WT_HOME/worktrees`.
- When omp is on `PATH` and `TERN_WT_HOME` is not set, `tern-wt` shares omp's default worktree root, usually `~/.omp/wt`.
- When `TERN_WT_HOME` is not set and `tern-wt` does not find an omp binary, the root is `~/.tern-wt/worktrees`.

`tern-wt` resolves the omp root as omp does (last checked against omp 19.4.0). It uses the first of these that has a usable value:

1. `$OMP_WORKTREE_DIR`
2. The omp setting `worktree.base`
3. The `wt` folder of the omp data folder

In the first two, omp removes the spaces at both ends and expands a leading `~` to the home folder. It ignores a value that is still relative.

The omp data folder is `~/.omp`, or `~/$PI_CONFIG_DIR` when that variable is set. For a profile in `OMP_PROFILE` or `PI_PROFILE`, omp adds `profiles/<profile>`. On Linux and macOS, `$XDG_DATA_HOME/omp` replaces the data folder when it exists on disk. For a profile, that folder is `$XDG_DATA_HOME/omp/profiles/<profile>`.

`tern-wt` reads the omp settings by running `omp config list --json` in `/`, so the omp settings of a project do not change the root.

### Worktrees in the root

- A managed worktree in the root is at `<root>/<repo>/<slug>`, two levels below the root, where `<repo>` is the folder name of the main checkout. In the root, the `.pool` folder contains the pool worktrees, and the `.trash` folder contains the worktrees that a teardown is deleting in the background. No command shows them.
- When the root is omp's worktree root, every other worktree in it is omp-owned, for example the `<n>-<hash>` folder of a pull request checkout or the folder of a `/wt` session. The commands treat omp-owned worktrees as follows:
  - `list` shows them only with `--all`.
  - `branches` marks them with `owner: "omp"`.
  - `create` opens them where they are.
  - `remove` refuses them with `not_managed`.
- omp checks out every pull request on the branch `pr-<n>`, so `create --pr <n>` reuses that checkout. For a pull request from the same repository, `create` reuses the checkout only when the head branch is not checked out in a worktree. In addition, the git config key `branch.pr-<n>.ompPrHeadRef`, which omp writes, must name that head branch or be unset.

### Unknown worktree root

When `TERN_WT_HOME` is not set and omp is installed, but `omp config list --json` fails in `/`, the worktree root is unknown, so `create`, `remove`, `list` and `branches` fail with `omp_failed`.

### Clone mode

Clone mode applies when omp is installed, even when `TERN_WT_HOME` is set. When the omp setting `worktree.clone` is true in the repository, `create` uses `omp worktree add` for every new linked worktree. For this setting, `tern-wt` also reads the omp settings of the project.

The new worktree starts as a copy-on-write clone of the main checkout, with its ignored files, for example `.env` and `node_modules`. These rules apply:

- `create` repairs the `.git` file of every submodule that the clone copied, so git works in each submodule at the commit that the branch records.
- A new branch has the same upstream as with plain `git worktree add -b`.
- When `omp config list --json` fails in the repository, `create` uses plain git and adds a warning.
- When omp 18.8.6 reads an invalid `.omp/config.yml`, it renames that file to `.omp/config.yml.broken-<id>`, so this run of `create` can change the repository.
- A rebuilt relocation and an ovnfs checkout do not use clone mode.
- With clone mode on, `create` does not use the pool worktree.

### Orphaned worktrees

`omp worktree clear` can delete a live managed worktree that omp sees as orphaned, for example when git has `worktree.useRelativePaths=true` or when you moved the main checkout. The skill describes how to run `omp worktree clear` safely, with a dry run first.

## ovnfs

### When a worktree is a checkout

ovnfs opens copy-on-write checkouts of a folder. When the `ovnfs` binary is on `PATH`, or `TERN_WT_OVNFS` names it, and the options file has `"checkout": "auto"`, `create` creates every new managed worktree as a checkout of the main checkout. `bin/tern-wt` adds `~/Library/Application Support/Tern/ovnfs/bin` to `PATH`, after the entries that it inherits from Tern, so `tern-wt` finds the ovnfs that Tern installs, even when Tern starts from the Dock.

### Name and contents

The checkout is named `<repo>-<slug>` and is in the ovnfs mount folder, for example `~/checkouts/<repo>-<slug>`. The name is lowercase, and every character other than a letter, a digit, `.`, `_` and `-` becomes `-`. For example, the checkout for the branch `Feat/Upper` of `MyApp` is `myapp-feat-upper`. Its tracked files start at the start commit, and its ignored files are copies of those of the main checkout. `create` does not write a branch, a commit or a file to the main checkout. While the checkout is open, ovnfs adds the git remote `ovnfs/<name>` to the main checkout, and `ovnfs rm` removes it.

### Managed checkouts

A checkout of the main checkout with that name is a managed checkout: `list`, `branches` and `create` report it with `kind: "checkout"` and `owner: "tern"`. A checkout that an agent or omp opened is not managed. A branch that is checked out in a linked worktree or in the main checkout still opens there, and the result of Relocate is always a linked worktree. When ovnfs fails, `create` fails with `ovnfs_failed` and the ovnfs message, and does not fall back to a linked worktree. To create linked worktrees, set `"checkout": "linked"`.

### Work that exists only in the checkout

Commits, stash entries and tags exist only in the checkout until you push them. Tear down stops with `dirty_worktree` when a commit or a stash entry exists only in the checkout. The error lists each one as `unpushed <commit>` or `stash <commit>`. Push the work first, or select Force delete. A teardown runs `ovnfs rm --force <name>` after its checks. The teardown policy then applies to the local branch of that name in the main checkout, and deletes it only when the history of the checkout's HEAD commit contains its tip. `tern-wt` writes nothing else to the main checkout, even with Force delete.
