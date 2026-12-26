# `ovnfs` and Tern facts

This page records what `ovnfs`, Tern, omp, git and gh printed for the behaviors that `tern-wt` and the plugin depend on. Every fact lists its id, the command, the exit status, the lines of output that matter and one `Outcome:` line. The other docs refer to a fact by its id. A new version of a tool can make a fact false, so rerun the command before you trust an outcome. The full transcripts are in this file at release `0.4.3`.

Unless a fact says otherwise, the facts come from 2026-12-01 with ovnfs v0.12.0, Tern 0.9.40, omp 19.4.0, git 2.50.1 (Apple Git-155) and gh 2.96.0. All commands ran in a scratch folder `$S` in `$TMPDIR` (on macOS `/private$S` is its real path). The scratch repository `$S/app` is a clone of `$S/origin.git` with the branches `main` and `feature/x`, an ignored `.env`, and the submodule `sub` with the nested submodule `inner`. The `ovnfs` facts ran against a daemon of their own (`OVNFS_STATE=$S/ostate OVNFS_MOUNT=$S/mnt ovnfs start`). The Tern facts ran in an isolated Tern window with its own `TERN_CONFIG_DIR`, `TERN_DAEMON_SOCKET`, `TERN_PLUGIN_DATA` and `HOME`, driven through its control socket.

## `ovnfs` facts

### `ovnfs ls` with no daemon (`ovnfs-ls-no-daemon`)

`ovnfs stop`, then `ovnfs ls --json`: exit 0 in 0.11 s, standard output `{"checkouts":[],"snapshots":[]}`, standard error `started ovnfs (log $S/ostate/serve.log)`.

Outcome: when the daemon is not running, `ovnfs ls --json` starts the daemon, exits 0 in about 0.1 s and prints the list. It does not hang and does not fail.

### `ovnfs new --rev` with a full commit id (`ovnfs-rev-commit`)

`ovnfs new $S/app --name app-feature-x --rev 2525263a…`: exit 0, last line `$S/mnt/app-feature-x`. In the checkout, `git status -b` prints `Not currently on any branch.`, and `git branch -a` lists `feature/x`, `main`, `remotes/origin/feature/x` and `remotes/origin/main`.

Outcome: `ovnfs new` accepts a full commit id for `--rev`, prints the checkout path last, and the checkout starts with a detached HEAD at that commit. The checkout contains the local branches and the `origin` refs of the source.

### `ovnfs new` with a name in use (`ovnfs-name-collision`)

`ovnfs new $S/app --name app-feature-x` a second time: exit 1, `exists: checkout app-feature-x already exists`.

Outcome: when a checkout with that name is open, `ovnfs new` exits 1 with the error `exists: checkout <name> already exists`.

### Submodules in a checkout (`ovnfs-submodules`)

In `app-feature-x`, opened with `--rev`: `sub/.git` is missing, `sub` is empty, `git -C sub rev-parse --show-toplevel` prints the checkout root, `git status --porcelain` prints nothing, and `git submodule status --recursive` prints `-5679940… sub`. `git submodule update --init --recursive` exits 0, checks out `sub` and `sub/inner`, and writes `gitdir: ../../../ostate/git/app-feature-x/modules/sub`. In `app-now`, opened without `--rev`, `sub/.git` is `gitdir: $S/ostate/git/app-now/modules/sub`, and `git submodule status --recursive` lists `sub` and `sub/inner` with exit 0.

Outcome: a checkout opened with `--rev` has empty submodule folders that are not initialized: the `.git` file is missing, and git in such a folder works on the checkout root. The checkout status is clean, `rev-list` prints no commit, and `git submodule update --init --recursive` in the checkout initializes the submodules at every depth and exits 0. After that update, git writes a `.git` file with a relative path into the `ovnfs` state folder. A checkout opened without `--rev` has working submodules. In that checkout, `ovnfs` writes a `.git` file for every submodule, with an absolute path into its state folder.

### `gh pr checkout` in a checkout (`ovnfs-gh-pr-checkout`)

Source: a clone of `octocat/Hello-World`. `ovnfs new $S/hello --name hello-pr-11827 --rev <origin/HEAD>`: exit 0. In the checkout, `gh pr checkout 11827 --branch pr-11827`: exit 0, `Switched to branch 'pr-11827'`, and `branch.pr-11827.remote` is `git@github.com:kazan1921/Hello-World.git`. `git -C $S/hello branch --list pr-11827` prints nothing.

Outcome: `gh pr checkout <n> --branch pr-<n>` works in a checkout. It creates the branch `pr-<n>` only in the checkout, not in the source.

### The path and the real path of a checkout (`checkout-realpath`)

`realpath $S/mnt/app-feature-x` prints `/private$S/mnt/app-feature-x`. `ovnfs ls --json` prints `"path":"$S/mnt/app-feature-x","source":"/private$S/app"`, exit 0.

Outcome: the `path` of `ovnfs ls --json` is the mount path as given, without resolving symbolic links. It differs from the `realpath` output when the mount path goes through a symbolic link. The `source` is a real path.

### `ovnfs rm` without `--force` (`rm-no-force`)

After `git commit --allow-empty -m 'local only'` in `app-now`, `ovnfs rm app-now`: exit 1, `conflict: checkout app-now holds 1 commit that no branch of /private$S/app reaches, 4ab175d9e3aa "local only": …`. `ovnfs rm app-feature-x`: exit 0, `removed app-feature-x`. `git -C $S/app remote` then prints `origin` and `ovnfs/app-now`.

Outcome: `ovnfs rm` without `--force` refuses with exit 1 and a `conflict:` message when the checkout contains a commit that is not on any branch of the source. When the source has every commit of the checkout, `ovnfs rm` removes the checkout. That removal also deletes the `ovnfs/<name>` remote of the source.

### What `ovnfs rm --force` removes (`rm-force-folder`)

`ovnfs rm --force app-now`: exit 0, `removed app-now`. The mount folder is then empty, `ovnfs ls --json` prints `{"checkouts":[],"snapshots":[]}`, and `git -C $S/app remote` prints only `origin`.

Outcome: `ovnfs rm --force` removes the checkout folder and its `ls --json` entry, and deletes the `ovnfs/<name>` remote of the source. That remote does not remain.

### The mount folder before the first checkout (`ovnfs-mount`)

With a scratch `HOME` and no `OVNFS_STATE` or `OVNFS_MOUNT`: `ovnfs config get mount` exits 1 without output, even while the daemon runs. After `ovnfs start`, `ovnfs status --json` exits 0 with `"mount":"$S/home-mount/checkouts"` and `"checkouts":0`. With the daemon stopped, `ovnfs status` prints `not running` and exits 1.

Outcome: while the daemon runs, `ovnfs status --json` prints the mount folder at `.mount` when the mount is not set, even without a checkout. With the daemon stopped, `ovnfs status` prints `not running` and exits 1. `ovnfs config get mount` prints nothing and exits 1.

### The git layout of a checkout (`ovnfs-layout`)

`git -C $S/mnt/app-feature-x rev-parse --path-format=absolute --git-common-dir --git-dir --is-bare-repository --show-toplevel`: exit 0, `/private$S/ostate/git/app-feature-x` twice, `false`, `/private$S/mnt/app-feature-x`. `--show-superproject-working-tree` prints nothing, and `.git` contains `gitdir: $S/ostate/git/app-feature-x`.

Outcome: a checkout is not bare, `--show-toplevel` prints the checkout path, `--show-superproject-working-tree` prints nothing, and the common git folder and the git folder are the same folder in the `ovnfs` state folder, not `<checkout>/.git`.

### The git config of a checkout (`ternissue-config-isolation`)

`git -C $S/mnt/app-feature-x config t.k v`: exit 0. `git -C $S/app config --get t.k`: exit 1. In the checkout, `config --show-origin --get t.k` prints `file:/private$S/ostate/git/app-feature-x/config	v`, and `stat` shows two different regular files.

Outcome: a key written in the checkout stays in the checkout. The config file of the checkout is a regular file of its own, not a link to the config file of the main checkout.

### `omp worktree list` and a checkout (`omp-worktree-list`)

While `app-feature-x` was open, `omp worktree list --json` in `$S/app`: exit 0, 33 `pr-checkout` entries and 1 `empty` entry, none of them for the scratch repository.

Outcome: `omp worktree list --json` does not list the checkout. Its 34 entries are omp-owned worktrees of other repositories.

## Tern facts for the processes of a pane

### The `tern process` verb (`P1`)

`tern process --help`: exit 0, `tern process BLOCK [--json]`.

Outcome: Tern 0.9.40 has the `tern process` verb, with `--json`.

### `tern process` for an idle shell (`P2`)

`tern process <block> --json` for a new tab: exit 0, `child` and `foreground` are the same `{ "pid": 41594, "name": "zsh", "argv": ["/bin/zsh"] }`, and `group` is 41594.

Outcome: for an idle shell, `child` and `foreground` are the same shell process, without a wrapper program between Tern and the shell.

### `tern process` for a running command (`P3`)

With `sleep 300` in the shell: exit 0, `child` is `zsh` and `foreground` is `{ "name": "sleep", "argv": ["sleep", "300"] }`. For a tab from `tern new tab --keep-open -- sleep 300`, `child` and `foreground` are the same `sleep` process.

Outcome: while a shell runs a command, `child` is the shell and `foreground` is the command. When the program of the tab is the command, `child` and `foreground` are that one command.

### `tern process` for omp (`P4`)

With `omp` in the shell: exit 0, `foreground` is `{ "pid": 42340, "name": "19.4.0", "argv": ["omp"] }`.

Outcome: `foreground` is omp, with `argv` `["omp"]`. Its `name` is `19.4.0`, the version, not `omp`.

### `tern process` for a block that is not a terminal (`P5`)

A browser block from `tern browser '{"op":"open","owner":5,"url":"file://$S/p5.html"}'`, even after `tern dock 7 right`: `tern process 7 --json` exits 1 with `tern process: no such pane in this session daemon`. Its `tern ls --json` entry has `"program": ""`, `"live": false` and `"browser": "file://$S/p5.html"`.

Outcome: for a block that is not a terminal, `tern process` exits 1 with `no such pane in this session daemon`. Its `tern ls --json` entry has an empty `program`, `live` false and a `browser` field.

### The name of a tab with no name (`P6`)

`tern ls --json`: exit 0, `"tabs": [ { "id": 6, "number": 1, "name": null, … } ]`.

Outcome: an unnamed tab has `"name": null`.

### A parked pane in `tern ls` (`P7`)

After `tern ctl --control $S/tern/ctl.sock plugins run park_pane` on a split pane (exit 0, `{"ok":true}`), `tern ls --json` exits 0. The pane is not in the `blocks` list of any tab, and the top-level `detached` array contains `{"id":154618822657,"cwd":"/private/tmp","program":"/bin/zsh","live":true,…}`. The `.park.cards` of `tern ctl state` include that pane.

Outcome: a parked pane is not in any tab of `tern ls --json`. It is in the top-level `detached` array, without a tab id or a session id.

## Tern facts for the wait before the setup line

### The conditions of `tern wait` (`W0`)

`tern wait --help`: exit 0, `tern wait BLOCK [--until exit|prompt|idle=MS] [--timeout SECONDS]` and `` `tern wait` exits with the program's status (124: out of time).``

Outcome: Tern 0.9.40 has the `idle=MS` condition.

### The prompt wait (`W1`)

`tern wait <block> --until prompt --timeout 30` immediately on a new tab, in five setups: the default macOS `zsh` prompt and the oh-my-zsh theme `robbyrussell`, each with `native_prompt` true and false, and `robbyrussell` with `prompt_style` `tern`. Every run: exit 0 in 0.02 s to 0.08 s, with the prompt on the screen.

Outcome: the prompt wait ends with exit 0 in less than 0.1 s in every setup, even with a prompt theme and the native prompt on. The hang of the prompt wait that the fork `flosrn/tern-worktrees` saw on Tern 0.9.16 did not occur on Tern 0.9.40.

### The idle wait (`W2`)

`tern wait <block> --until idle=1000 --timeout 30` in the same five setups: exit 0 after 1.02 s to 1.07 s.

Outcome: the idle wait ends with exit 0 after about 1 s in every setup.

### The setup line from the plugin (`W3`)

The plugin of this repository (0.3.2), linked with `tern plugin link`, with the options file `{"setup":{"t1facts/app":["touch .setup-ran"]}}`, `native_prompt` true and `prompt_style` `tern`. The clone `$S/w3app` has the `origin` `https://github.com/t1facts/app.git`. `plugins run plugin.tern-worktrees.new` (exit 0), then the new branch `feature/w3b` from the branch picker. `git worktree list` (exit 0) shows `feature-w3b` in the worktree root, the worktree contains `.setup-ran`, `tern capture` of the tab shows `touch .setup-ran`, and the toasts were `Created worktree` and `…terminal prompts disabled`.

Outcome: the plugin opened the worktree tab, typed the setup line into it, and the line ran. The toasts were `Created worktree` and a warning from the failed fetch of the scratch `origin` URL, which does not point to a real repository.

## Tern facts for the modules of a plugin

### `require` of a module in `lib/` (`R1`)

From 2026-12-19, with `tern 0.9.60 (ce4a63c)`. A scratch plugin loaded 20 modules `lib/m01.luau` to `lib/m20.luau` of 177 lines each with `require("./lib/mNN")`, each module from `m02` on loading `./m01` and the module before it. `tern plugin link` (exit 0), then the log line `t14probe load_ms=28.285 same_table=true nested_same=true tern_visible=true suffix_ok=false … could not resolve child component "m02.luau" outside_ok=false … could not get parent of requiring context`. Five `tern plugin reload` runs logged `body_ms` 0.017 to 0.035 and `load_ms` 12.3 to 21.0, and the log does not contain an `exceeded` line.

Outcome: `require("./lib/a")` loads `lib/a.luau`. The form with the `.luau` suffix fails. A path resolves relative to the file that calls `require`, so `./m01` in `lib/m02.luau` loads `lib/m01.luau`, and a path to a file that is not in the plugin folder fails. Every `require` of one module in a VM returns the same table, even through a different module. A module can use the `tern` global. Loading the 20 modules took 12 ms to 28 ms of wall time, including compiling, and the module bodies ran for less than 0.04 ms of it. Compiling a module is native time, which the 50 ms budget of the window load does not count, and none of the loads wrote an `exceeded` line.
