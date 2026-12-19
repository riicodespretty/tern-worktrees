# `ovnfs` and Tern facts

This page records what `ovnfs`, Tern, omp, git and gh printed for the behaviors that `tern-wt` and the plugin depend on: ovnfs checkouts, the processes of a pane, and the wait before the setup line. Each section gives the command, its exit status, the lines of its output that matter and one `Outcome:` line. The id in the heading of a section is the name that the other docs use for its fact. A new version of one of these tools can make a fact false, so run the command again before you trust an outcome from this page. In the commands and outputs, `~` replaces the home folder of the user who ran them, `<user>@<host>` replaces the user name and the host name, and `<repository>` replaces the working tree of this repository.

The facts come from 2026-12-01, with these versions:

```text
$ ovnfs --version
ovnfs v0.12.0 go1.27.3 darwin/arm64
$ tern --version
tern 0.9.40 (86df9c9)
$ omp --version
omp/19.4.0
$ git --version
git version 2.50.1 (Apple Git-155)
$ gh --version
gh version 2.96.0 (2026-07-02)
```

The `ovnfs` on `PATH` was `~/Library/Application Support/Tern/ovnfs/bin/ovnfs`.

## Setup

Each command ran in a scratch folder in `$TMPDIR`. In the outputs below, `$S` stands for that folder. On macOS `$TMPDIR` is in `/var`, a symbolic link to `/private/var`, so some outputs show `/private$S`. A `…` marks a part of a long output that is left out, and some JSON objects that Tern printed on more than one line are shown on one line.

The scratch repository `$S/app` is a clone of the bare repository `$S/origin.git`. It has the branches `main` and `feature/x`, an ignored `.env` file, and the submodule `sub`, which holds the nested submodule `inner`. The two submodules are initialized.

The `ovnfs` facts ran against a daemon of their own, with its state and its mount in the scratch folder:

```sh
export OVNFS_STATE=$S/ostate OVNFS_MOUNT=$S/mnt
ovnfs start
```

The Tern facts ran in an isolated Tern window, started with these variables and driven through its control socket:

```sh
export TERN_CONFIG_DIR=$S/tern/config TERN_DAEMON_SOCKET=$S/tern/d.sock TERN_PLUGIN_DATA=$S/tern/plugin-data HOME=$S/tern/home
/Applications/Tern.app/Contents/MacOS/tern --control $S/tern/ctl.sock
```

The plugin processes of that window got the scratch `HOME`. The shells of its tabs got the home folder of the user as `HOME` and read the user's `~/.zshrc`, which sets the oh-my-zsh theme `robbyrussell`.

## `ovnfs` facts

### `ovnfs ls` with no daemon (`ovnfs-ls-no-daemon`)

```text
$ ovnfs stop
stopped ovnfs
exit=0
$ ovnfs ls --json   (daemon stopped)
exit=0
stdout:
{"checkouts":[],"snapshots":[]}
stderr:
started ovnfs (log $S/ostate/serve.log)
seconds=.111858000
```

Outcome: with no daemon, `ovnfs ls --json` starts the daemon, exits 0 in about 0.1 s and prints the list. It does not hang and does not fail.

### `ovnfs new --rev` with a full commit id (`ovnfs-rev-commit`)

```text
$ ovnfs new $S/app --name app-feature-x --rev 2525263a2e532855ab0222fbc8f8a9bba935dbda
$S/mnt/app-feature-x
exit=0
$ git -C $S/mnt/app-feature-x status -b
Not currently on any branch.
nothing to commit, working tree clean
exit=0
$ git -C $S/mnt/app-feature-x log --oneline -1
2525263 x
$ git -C $S/mnt/app-feature-x branch -a
* (no branch)
  feature/x
  main
  remotes/origin/feature/x
  remotes/origin/main
```

Outcome: `ovnfs new` accepts a full commit id for `--rev`, prints the checkout path last, and the checkout starts with a detached HEAD at that commit. The local branches and the `origin` refs of the source are in the checkout.

### `ovnfs new` with a name in use (`ovnfs-name-collision`)

```text
$ ovnfs new $S/app --name app-feature-x
exists: checkout app-feature-x already exists
exit=1
```

Outcome: when a checkout with that name is open, `ovnfs new` gives exit 1 and the error `exists: checkout <name> already exists`.

### Submodules in a checkout (`ovnfs-submodules`)

In the checkout `app-feature-x`, opened with `--rev`:

```text
$ cat $S/mnt/app-feature-x/sub/.git
cat: $S/mnt/app-feature-x/sub/.git: No such file or directory
exit=1
$ ls -A $S/mnt/app-feature-x/sub
$ ls -A $S/mnt/app-feature-x/sub/inner
ls: cannot access '$S/mnt/app-feature-x/sub/inner': No such file or directory
$ git -C $S/mnt/app-feature-x/sub status
Not currently on any branch.
nothing to commit, working tree clean
exit=0
$ git -C $S/mnt/app-feature-x/sub rev-parse --show-toplevel
/private$S/mnt/app-feature-x
$ git -C $S/mnt/app-feature-x status --porcelain
exit=0
$ git -C $S/mnt/app-feature-x rev-list HEAD --branches --not --remotes
exit=0
$ git -C $S/app rev-parse origin/feature/x
2525263a2e532855ab0222fbc8f8a9bba935dbda
$ git -C $S/mnt/app-feature-x merge-base --is-ancestor 2525263a2e532855ab0222fbc8f8a9bba935dbda HEAD
exit=0
$ git -C $S/mnt/app-feature-x submodule status --recursive
-5679940a2e7b4f0bffa979738d0bad0cebd79be4 sub
exit=0
```

Then, in the same checkout:

```text
$ git -C $S/mnt/app-feature-x submodule update --init --recursive
Cloning into '/private$S/mnt/app-feature-x/sub'...
done.
Submodule path 'sub': checked out '5679940a2e7b4f0bffa979738d0bad0cebd79be4'
Submodule 'inner' ($S/inner.git) registered for path 'sub/inner'
Cloning into '/private$S/mnt/app-feature-x/sub/inner'...
done.
Submodule path 'sub/inner': checked out 'c125d1df117aeb16ab8b1aa6a1b836a98135b0c4'
exit=0
$ cat $S/mnt/app-feature-x/sub/.git
gitdir: ../../../ostate/git/app-feature-x/modules/sub
$ git -C $S/mnt/app-feature-x/sub status
HEAD detached at 5679940
nothing to commit, working tree clean
exit=0
$ git -C $S/mnt/app-feature-x/sub/inner status
HEAD detached at c125d1d
nothing to commit, working tree clean
exit=0
$ git -C $S/mnt/app-feature-x status --porcelain
exit=0
```

For comparison, a checkout `app-now` opened with no `--rev`:

```text
$ ovnfs new $S/app --name app-now
$S/mnt/app-now
exit=0
$ cat $S/mnt/app-now/sub/.git
gitdir: $S/ostate/git/app-now/modules/sub
$ ls -A $S/mnt/app-now/sub
.git
.gitmodules
inner
sub.txt
$ cat $S/mnt/app-now/sub/inner/.git
gitdir: $S/ostate/git/app-now/modules/sub/modules/inner
$ git -C $S/mnt/app-now/sub status
On branch main
Your branch is up to date with 'origin/main'.

nothing to commit, working tree clean
exit=0
$ git -C $S/mnt/app-now/sub/inner status
Not currently on any branch.
nothing to commit, working tree clean
exit=0
$ git -C $S/mnt/app-now status --porcelain
exit=0
$ git -C $S/mnt/app-now submodule status --recursive
 5679940a2e7b4f0bffa979738d0bad0cebd79be4 sub (heads/main)
 c125d1df117aeb16ab8b1aa6a1b836a98135b0c4 sub/inner (heads/main)
exit=0
```

Outcome: a checkout opened with `--rev` has empty submodule folders that are not initialized: no `.git` file, and git in such a folder works on the checkout root. The checkout status is clean, `rev-list` prints no commit, and `git submodule update --init --recursive` in the checkout initializes each depth with exit 0. After that update, git writes a `.git` file with a relative path into the `ovnfs` state folder. A checkout opened with no `--rev` has working submodules. In that checkout, `ovnfs` writes a `.git` file with an absolute path into its state folder for each submodule.

### `gh pr checkout` in a checkout (`ovnfs-gh-pr-checkout`)

The source is a clone of the public repository `octocat/Hello-World`. Pull request 11827 comes from the fork `kazan1921/Hello-World`.

```text
$ git -C $S/hello rev-parse origin/HEAD
7fd1a60b01f91b314f59955a4e4d4e80d8edf11d
$ ovnfs new $S/hello --name hello-pr-11827 --rev 7fd1a60b01f91b314f59955a4e4d4e80d8edf11d
$S/mnt/hello-pr-11827
exit=0
$ cd $S/mnt/hello-pr-11827 && gh pr checkout 11827 --branch pr-11827
From https://github.com/octocat/Hello-World
 * [new ref]         refs/pull/11827/head -> pr-11827
Previous HEAD position was 7fd1a60 Merge pull request #6 from Spaceghost/patch-1
Switched to branch 'pr-11827'
exit=0
$ git status -b --short
## pr-11827
$ git config --get-regexp '^branch\.pr-11827\.'
branch.pr-11827.remote git@github.com:kazan1921/Hello-World.git
branch.pr-11827.pushremote git@github.com:kazan1921/Hello-World.git
branch.pr-11827.merge refs/heads/fix-misprint
$ git -C $S/hello branch --list pr-11827
exit=0
```

Outcome: `gh pr checkout <n> --branch pr-<n>` works in a checkout. It makes the branch `pr-<n>` in the checkout only, and the source gets no such branch.

### The path and the real path of a checkout (`checkout-realpath`)

```text
$ realpath $S/mnt/app-feature-x
/private$S/mnt/app-feature-x
exit=0
$ ovnfs ls --json
{"checkouts":[{"name":"app-feature-x","id":"COJA3AKU46ZAYB763VAFD53FBP","path":"$S/mnt/app-feature-x","source":"/private$S/app","base":"b_52b735aaa63b","git":true,"dirty":true,…},{"name":"app-now",…,"path":"$S/mnt/app-now","source":"/private$S/app",…,"git":true,"dirty":false,…}],…}
exit=0
```

Outcome: the `path` of `ovnfs ls --json` is the mount path as given, with no symbolic link resolved. It is not equal to the `realpath` output when the mount path goes through a symbolic link. The `source` is a real path.

### `ovnfs rm` without `--force` (`rm-no-force`)

```text
$ git -C $S/app remote -v   (before each removal)
origin	$S/origin.git (fetch)
origin	$S/origin.git (push)
ovnfs/app-feature-x	$S/ostate/git/app-feature-x (fetch)
ovnfs/app-feature-x	$S/ostate/git/app-feature-x (push)
ovnfs/app-now	$S/ostate/git/app-now (fetch)
ovnfs/app-now	$S/ostate/git/app-now (push)
$ git -C $S/mnt/app-now commit --allow-empty -m 'local only'
new commit 4ab175d9e3aa51863113658017f4fe8eb1dd10e4
$ ovnfs rm app-now   (one commit not on origin)
conflict: checkout app-now holds 1 commit that no branch of /private$S/app reaches, 4ab175d9e3aa "local only": `ovnfs land app-now` or `ovnfs apply app-now --branch NAME` can preserve the original commits; `ovnfs rm app-now --force` discards it; a cherry-pick or rebase can keep the changes without keeping the original commit IDs
exit=1
$ ovnfs rm app-feature-x   (all commits on origin)
removed app-feature-x
exit=0
$ git -C $S/app remote
origin
ovnfs/app-now
```

Outcome: `ovnfs rm` without `--force` refuses with exit 1 and a `conflict:` message when the checkout holds a commit that is on no branch of the source. When the source holds each commit of the checkout, `ovnfs rm` removes the checkout. That removal also deletes the `ovnfs/<name>` remote of the source.

### What `ovnfs rm --force` removes (`rm-force-folder`)

```text
$ ovnfs rm --force app-now
removed app-now
exit=0
$ ls -A $S/mnt
(no output)
$ test -e $S/mnt/app-now || echo gone
gone
$ ovnfs ls --json
{"checkouts":[],"snapshots":[]}
exit=0
$ git -C $S/app remote
origin
```

Outcome: `ovnfs rm --force` removes the checkout folder and its `ls --json` entry, and deletes the `ovnfs/<name>` remote of the source. No remote stays.

### The mount folder before the first checkout (`ovnfs-mount`)

These commands ran with `HOME` set to a scratch folder and no `OVNFS_STATE` or `OVNFS_MOUNT`, so no setting names the mount:

```text
$ ovnfs config get mount
exit=1
$ ovnfs --help
  --mount DIR   checkout mount (a free drive letter on Windows), env OVNFS_MOUNT, mount in ~/.o2/ovnfs.yml (default $S/home-mount/checkouts)
$ ovnfs start
started ovnfs (pid 40656, log $S/home-mount/.local/state/ovnfs/serve.log)
exit=0
$ ovnfs status --json
{"version":5,"build_version":"v0.12.0","pid":40656,…,"mount":"$S/home-mount/checkouts","state":"$S/home-mount/.local/state/ovnfs",…,"checkouts":0,…}
exit=0
$ ovnfs config get mount   (daemon running)
exit=1
```

With the daemon stopped, `ovnfs status` printed `not running` and exited 1.

Outcome: while the daemon runs, `ovnfs status --json` prints the mount folder at `.mount` when the mount is not set, also with no checkout. With the daemon stopped, `ovnfs status` prints `not running` and exits 1. `ovnfs config get mount` prints nothing and exits 1.

### The git layout of a checkout (`ovnfs-layout`)

```text
$ git -C $S/mnt/app-feature-x rev-parse --path-format=absolute --git-common-dir --git-dir --is-bare-repository --show-toplevel
/private$S/ostate/git/app-feature-x
/private$S/ostate/git/app-feature-x
false
/private$S/mnt/app-feature-x
exit=0
$ git -C $S/mnt/app-feature-x rev-parse --show-superproject-working-tree
(no output)
exit=0
$ cat $S/mnt/app-feature-x/.git
gitdir: $S/ostate/git/app-feature-x
```

Outcome: a checkout is not bare, `--show-toplevel` gives the checkout path, `--show-superproject-working-tree` prints nothing, and the common git folder and the git folder are the same folder in the `ovnfs` state folder, not `<checkout>/.git`.

### The git config of a checkout (`ternissue-config-isolation`)

```text
$ git -C $S/mnt/app-feature-x config t.k v
exit=0
$ git -C $S/app config --get t.k
exit=1
$ git -C $S/mnt/app-feature-x config --get t.k
v
exit=0
$ git -C $S/mnt/app-feature-x config --show-origin --get t.k
file:/private$S/ostate/git/app-feature-x/config	v
$ stat -f '%HT %i' $S/ostate/git/app-feature-x/config $S/app/.git/config
Regular File 175863255
Regular File 175862966
```

Outcome: a key written in the checkout stays in the checkout. The config file of the checkout is a regular file of its own, not a link to the config file of the main checkout.

### `omp worktree list` and a checkout (`omp-worktree-list`)

While the checkout `app-feature-x` was open on `$S/app`:

```text
$ cd $S/app && omp worktree list --json > omp-worktree-list.json
exit=0
$ jq -r '.[].kind' omp-worktree-list.json | sort | uniq -c
      1 empty
     33 pr-checkout
$ grep -c t1facts omp-worktree-list.json
0
```

Outcome: `omp worktree list --json` does not list the checkout. Its 34 entries are omp-owned worktrees of other repositories.

## Tern facts for the processes of a pane

### The `tern process` verb (`P1`)

```text
$ tern process --help
tern process BLOCK [--json]
exit=0
```

Outcome: Tern 0.9.40 has the `tern process` verb, with `--json`.

### `tern process` for an idle shell (`P2`)

A new tab with an idle shell:

```text
$ tern process 4294967298 --json
{
  "pane": 4294967298,
  "child": { "pid": 41594, "name": "zsh", "argv": ["/bin/zsh"], "cwd": "/private/tmp" },
  "group": 41594,
  "foreground": { "pid": 41594, "name": "zsh", "argv": ["/bin/zsh"], "cwd": "/private/tmp" }
}
exit=0
```

Outcome: for an idle shell, `child` and `foreground` are the same shell process, with no wrapper program between Tern and the shell.

### `tern process` for a running command (`P3`)

The shell of a new tab runs `sleep 300`:

```text
$ tern process 12884901890 --json
{
  "pane": 12884901890,
  "child": { "pid": 42271, "name": "zsh", "argv": ["/bin/zsh"], "cwd": "/private/tmp" },
  "group": 42290,
  "foreground": { "pid": 42290, "name": "sleep", "argv": ["sleep", "300"], "cwd": "/private/tmp" }
}
exit=0
```

A tab with the program `sleep 300` and no shell (`tern new tab --keep-open -- sleep 300`):

```text
$ tern process 34359738370 --json
{
  "pane": 34359738370,
  "child": { "pid": 42985, "name": "sleep", "argv": ["sleep", "300"], "cwd": "/private/tmp" },
  "group": 42985,
  "foreground": { "pid": 42985, "name": "sleep", "argv": ["sleep", "300"], "cwd": "/private/tmp" }
}
exit=0
```

Outcome: while a shell runs a command, `child` is the shell and `foreground` is the command. When the program of the tab is the command, `child` and `foreground` are that one command.

### `tern process` for omp (`P4`)

The shell of a new tab runs `omp`:

```text
$ tern process 17179869186 --json
{
  "pane": 17179869186,
  "child": { "pid": 42321, "name": "zsh", "argv": ["/bin/zsh"], "cwd": "/private/tmp" },
  "group": 42340,
  "foreground": { "pid": 42340, "name": "19.4.0", "argv": ["omp"], "cwd": "/private/tmp" }
}
exit=0
```

Outcome: `foreground` is omp, with `argv` `["omp"]`. Its `name` is `19.4.0`, the version, not `omp`.

### `tern process` for a block that is not a terminal (`P5`)

A browser block, opened over block 5 with `tern browser '{"op":"open","owner":5,"url":"file://$S/p5.html"}'`, then docked with `tern dock 7 right`:

```text
$ tern process 7 --json
tern process: no such pane in this session daemon
exit=1
```

Its entry in `tern ls --json`, before the dock:

```json
{
  "id": 7,
  "title": "",
  "cwd": "/private$S/tern/home",
  "program": "",
  "args": [],
  "command": null,
  "browser": "file://$S/p5.html",
  "cols": 0,
  "rows": 0,
  "exited": null,
  "keep_open": false,
  "focused": false,
  "live": false,
  "pip": { "owner": 5, "corner": "br", "stashed": null }
}
```

After the dock, the entry kept `"program": ""` and `"live": false`, and `tern process 7 --json` gave the same error.

Outcome: for a block that is not a terminal, `tern process` exits 1 with `no such pane in this session daemon`. Its `tern ls --json` entry has an empty `program`, `live` false and a `browser` field.

### The name of a tab with no name (`P6`)

```text
$ tern ls --json
{ "sessions": [ { "id": 4, "name": "Default", "tabs": [ { "id": 6, "number": 1, "name": null, … } ] } ], "detached": [] }
exit=0
```

Outcome: a tab with no name has `"name": null`.

### A parked pane in `tern ls` (`P7`)

Block 25769803777 was split from tab 2, given the focus with `tern focus`, then parked with the `park_pane` action (`tern ctl --control $S/tern/ctl.sock plugins run park_pane`):

```text
$ tern ls --json
{"id":4,"name":"Default","tabs":[{"id":6,"blocks":[5,7]},{"id":4294967297,"blocks":[4294967298]},…]}
"detached": [
  {
    "id": 25769803777,
    "title": "<user>@<host>:/private/tmp",
    "cwd": "/private/tmp",
    "program": "/bin/zsh",
    "args": [],
    "command": null,
    "cols": 80,
    "rows": 24,
    "exited": null,
    "keep_open": false,
    "focused": false,
    "live": true
  }
]
$ tern ctl --control $S/tern/ctl.sock state   (.park.cards)
[{"pane":25769803777,"label":"tmp","stack":"quiet","group":"idle","suit":"idle","face":false}]
```

The first run did not record the exit status, so a second isolated Tern window ran the steps again. It parked block 154618822657 from a new tab:

```text
$ tern ctl --control $S/tern/ctl.sock plugins run park_pane
{"ok":true}
exit=0
$ tern ls --json
exit=0
[5,7,4294967298,8589934594,12884901890,17179869186,34359738370,47244640258,137438953474,9,150323855362]   (the block ids of each tab)
[…,{"id":154618822657,"title":"<user>@<host>:/private/tmp","cwd":"/private/tmp","program":"/bin/zsh","args":[],"command":null,"cols":80,"rows":24,"exited":null,"keep_open":false,"focused":false,"live":true}]   (.detached)
$ tern ctl --control $S/tern/ctl.sock state
exit=0
[…,{"pane":154618822657,"label":"tmp","stack":"quiet","group":"idle","suit":"idle","face":true}]   (.park.cards)
```

Outcome: a parked pane is in no tab of `tern ls --json`. It is in the top-level `detached` array, with no tab id and no session id.

## Tern facts for the wait before the setup line

### The conditions of `tern wait` (`W0`)

```text
$ tern wait --help
tern wait BLOCK [--until exit|prompt|idle=MS] [--timeout SECONDS]
`tern wait` exits with the program's status (124: out of time).
exit=0
```

Outcome: Tern 0.9.40 has the `idle=MS` condition.

### The prompt wait (`W1`)

Each run opened a new tab, then ran `tern wait <block> --until prompt --timeout 30` at once. The settings went into `settings.json`, then the `reload_config` action ran. The native prompt is on by default in Tern 0.9.40. The default prompt is the macOS prompt of `zsh`, from a `shell` setting that starts `zsh` with an empty `.zshrc`. One run, with the `robbyrussell` theme and `native_prompt` true:

```text
$ tern wait 85899345922 --until prompt --timeout 30
(no output)
exit=0
```

The table sums up the five runs, one row for each setup, with the seconds of each wait and the last line on the screen:

```text
default prompt, native_prompt=true                   exit=0  seconds=0.03  screen: <user>@<host> tmp %
default prompt, native_prompt=false                  exit=0  seconds=0.02  screen: <user>@<host> tmp %
robbyrussell, native_prompt=true                     exit=0  seconds=0.08  screen: ➜  tmp
robbyrussell, native_prompt=false                    exit=0  seconds=0.08  screen: ➜  tmp
robbyrussell, native_prompt=true, prompt_style=tern  exit=0  seconds=0.07  screen: (blank, Tern draws the prompt)
```

Outcome: the prompt wait ends with exit 0 in less than 0.1 s in each setup, with a prompt theme and the native prompt on too. The hang of the prompt wait that the fork `flosrn/tern-worktrees` saw on Tern 0.9.16 did not occur on Tern 0.9.40.

### The idle wait (`W2`)

The same setups, with `tern wait <block> --until idle=1000 --timeout 30`. One run, with the `robbyrussell` theme and `native_prompt` true:

```text
$ tern wait 94489280514 --until idle=1000 --timeout 30
(no output)
exit=0
```

The table sums up the five runs, one row for each setup:

```text
default prompt, native_prompt=true                   exit=0  seconds=1.02
default prompt, native_prompt=false                  exit=0  seconds=1.02
robbyrussell, native_prompt=true                     exit=0  seconds=1.07
robbyrussell, native_prompt=false                    exit=0  seconds=1.07
robbyrussell, native_prompt=true, prompt_style=tern  exit=0  seconds=1.07
```

Outcome: the idle wait ends with exit 0 after about 1 s in each setup.

### The setup line from the plugin (`W3`)

The plugin in the working tree of this repository, at `origin/develop`, was linked into the isolated window with `tern plugin link`. Its options file held `{"setup":{"t1facts/app":["touch .setup-ran"]}}`. The scratch clone `$S/w3app` had the `origin` URL `https://github.com/t1facts/app.git` and a local branch `feature/w3`. The settings were `native_prompt` true and `prompt_style` `tern`. A tab in `$S/w3app` had the focus. The `plugin.tern-worktrees.new` action opened the branch picker for that tab, and `feature/w3` was picked from it.

```text
$ git -C $S/w3app worktree list
/private$S/w3app                                  4cebe1d [main]
$S/tern/home/.omp/wt/w3app/feature-w3             2525263 [feature/w3]
$ ls -A $S/tern/home/.omp/wt/w3app/feature-w3
.git
.gitignore
.gitmodules
.setup-ran
README
sub
x.txt
$ tern capture 9
  touch .setup-ran
```

The first run did not record the exit statuses, so a second isolated Tern window ran the steps again with a new local branch `feature/w3b`:

```text
$ tern plugin link <repository>
linked tern-worktrees 0.3.2 → <repository>
exit=0
$ tern ctl --control $S/tern/ctl.sock plugins run plugin.tern-worktrees.new
{"ok":true}
exit=0
$ tern ctl --control $S/tern/ctl.sock type "feature/w3b" ; tern ctl --control $S/tern/ctl.sock key Enter
{"ok":true,"focused":"input"}
{"ok":true,"focused":"textarea.tv-input"}
exit=0
$ tern ctl --control $S/tern/ctl.sock tree   (texts, 1 s after Enter)
Created worktree
…r 'https://github.com': terminal prompts disabled
$ git -C $S/w3app worktree list
/private$S/w3app                                  4cebe1d [main]
$S/tern/home/.omp/wt/w3app/feature-w3             2525263 [feature/w3]
$S/tern/home/.omp/wt/w3app/feature-w3b            2525263 [feature/w3b]
exit=0
$ ls -A $S/tern/home/.omp/wt/w3app/feature-w3b
.git
.gitignore
.gitmodules
.setup-ran
README
sub
x.txt
exit=0
$ tern capture 146028888065
  touch .setup-ran
exit=0
```

Outcome: the plugin opened the worktree tab, typed the setup line into it, and the line ran. The toasts were `Created worktree` and a warning from the failed fetch of the scratch `origin` URL, which names no real repository.

## Tern facts for the modules of a plugin

### `require` of a module in `lib/` (`R1`)

This fact comes from 2026-12-19, with `tern 0.9.60 (ce4a63c)`. A scratch plugin `t14-require-probe` had a window entry and 20 modules `lib/m01.luau` to `lib/m20.luau`, of 177 lines each, 3540 lines in all. Each module from `m02` on loaded `./m01` and the module before it with `require`. The window entry loaded the 20 modules with `require("./lib/mNN")`, measured that time with `os.clock`, compared a second `require("./lib/m01")` with the first, and wrote the result with `tern.log.warn`. Each module measured the time of its own body. The window log of Tern is `~/Library/Logs/Tern/tern.log`.

```text
$ tern plugin link $S/probe-plugin
linked t14-require-probe 0.0.1 → $S/probe-plugin
$ grep -o 't14probe .*' ~/Library/Logs/Tern/tern.log   (first load)
t14probe load_ms=28.285 same_table=true nested_same=true tern_visible=true suffix_ok=false suffix_same=false suffix_err=runtime error: error requiring module "./lib/m02.luau": could not resolve child component "m02.luau"
 outside_ok=false outside_err=runtime error: error requiring module "../outside": could not get parent of requiring context
$ tern plugin reload t14-require-probe   (5 times)
$ grep -o 't14probe body_ms=[0-9.]* load_ms=[0-9.]*' ~/Library/Logs/Tern/tern.log
t14probe body_ms=0.017 load_ms=12.310
t14probe body_ms=0.035 load_ms=21.034
t14probe body_ms=0.032 load_ms=20.794
t14probe body_ms=0.034 load_ms=20.125
t14probe body_ms=0.032 load_ms=20.834
t14probe body_ms=0.030 load_ms=20.257
$ grep -c 'exceeded' ~/Library/Logs/Tern/tern.log   (lines after the link)
0
$ tern plugin unlink t14-require-probe
unlinked t14-require-probe ($TERN_PLUGINS/t14-require-probe.path)
```

Outcome: `require("./lib/a")` loads `lib/a.luau`. The form with the `.luau` suffix fails. A path resolves relative to the file that calls `require`, so `./m01` in `lib/m02.luau` loads `lib/m01.luau`, and a path to a file that is not in the plugin folder fails. Each `require` of one module in a VM gives the same table, also through a different module. A module can use the `tern` global. The load of the 20 modules was 12 ms to 28 ms of wall time, compiling included, and the module bodies ran for less than 0.04 ms of it. Compiling a module is native time, which the 50 ms budget of the window load does not count, and no load wrote an `exceeded` line.

## Clean up

Each checkout that these facts opened was removed: `app-feature-x` with `ovnfs rm`, `app-now` and `hello-pr-11827` with `ovnfs rm --force`. After the removals, `git remote` in each source printed only `origin`, so no `ovnfs/<name>` remote stayed to delete. The scratch `ovnfs` daemons and the isolated Tern window and daemon were stopped. The scratch plugin `t14-require-probe` of `R1` was unlinked and its folder deleted.
