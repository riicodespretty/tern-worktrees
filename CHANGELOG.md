# Changelog

## [0.4.3](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.4.3 "2026-12-20")

### Fix

- Give `path_conflict` when `create` tried to remove a stale checkout lock and that lock is there again. Before, `create` removed that lock again
- Compare the sizes of two files first when a teardown compares the files of a worktree

### Config

- Run the mutation tests in CI as 15 shard jobs, balanced by the mean time of 3 or more runs. A run ends after 5 to 6 minutes, against 7 to 8 minutes before
- Make a test kill each mutant. Data sets a limit for each loop that a mutant made endless, so no mutant ends by the timeout of Stryker
- Pin StyLua 2.7.0 and luau-lsp 1.71.0 in CI
- Check that a release branch changes only `*.md` files and `plugin.toml`, and give the gate job the name `Pull request gate` on a pull request
- Do not block a black-box test on `bin/tern-wt`, so the test limit stops a process that does not end

## [0.4.2](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.4.2 "2026-12-19")

No command and no plugin behavior changes in this version.

### Config

- Put the source of the CLI in one folder for each domain and each command
- Put the window half of the plugin in modules in `lib/`. `window.luau` stays the entry file of the plugin
- Lint with the full Ultracite presets and with type-aware linting, and import each `src/` module through the `@/` alias
- Lint the Luau files with `selene` and the Luau lints of `.luaurc`, with a limit of 500 code lines for a file
- Test in two layers. White-box tests are in the folder of their source. Black-box tests start `bin/tern-wt` as a process
- Run the mutation tests in CI as 10 shard jobs for a push to `develop`. A release goes into `main` only when the `Release gate` check finds a green mutation run of its `develop` commit
- Run only the format, lint and type checks in the pre-commit hook

### Docs

- Add `CONTRIBUTING.md` with the setup, the gates, the source layout, the test layers and the Luau rules

## [0.4.1](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.4.1 "2026-12-13")

### Fix

- Keep a commit that only a remote-tracking ref of a left checkout holds. This applies when the fetch refspecs of `origin` in that checkout do not write the ref, for example in a clone of one branch. `create` then gives `git_failed` with the hint to push the commit. Before, the finish of the checkout set the ref to the commit of the main checkout, and no ref held the commit (#146)
- Give `path_conflict` when the tern-wt folder (`$TERN_WT_HOME`, else `~/.tern-wt`) is not a folder of this user alone, as for its lock folder `locks`. Before, `create` examined only `locks`, so a different user with write access to the tern-wt folder could replace `locks`. The tern-wt folder can be a symbolic link to such a folder, and `create` then holds the lock in the folder that the link goes to. `create` makes the two folders with mode 700 when they are not there. `create` and Relocate also make the tern-wt folder with mode 700 before they add a linked worktree in it, and `clone` before it adds a clone in it. For a folder of your own that the group or other users can write to, run `chmod go-w <path>`. On Linux, the tern-wt folder that an earlier version made with its first linked worktree can be a folder that the group can write to (#146)
- Give `path_conflict` with the folder as `path` when a parent of the tern-wt folder is a file. A parent folder that denies access to this user gives the same error, and so does a tern-wt folder that is a symbolic link to nothing or in a loop of links. Before, `create` gave `git_failed` (#146)
- Read the user id of the process directly. The lock folder check then works for a user with no entry in the password file (#146)

### Docs

- Document that `issue-ref --stdin` does not count the spaces and line breaks around its text (#146)
- Document the lock folder of a checkout in `docs/Usage.md` and in the skill (#146)

## [0.4.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.4.0 "2026-12-12")

### Feature

- Run the `tern` that started the pane, from `TERN_EXE`, when `tern-wt` runs in a Tern pane. Before, `tern-wt` found a Tern that is not in `/Applications` only through `PATH`
- Add the `rebuildable` key of the options file. For each repository, by name with owner, it lists more path segments of ignored output, for example `test-results`. `remove` deletes that output, and Relocate does not carry it
- Add `tern-wt --help`, `tern-wt help <command>` and `tern-wt <command> --help`. Before, `tern-wt` with no arguments gave `bad_args`
- Link the skill at `~/.agents/skills/tern-worktrees`, which omp and other agents read. Before, `setup` linked `~/.omp/agent/skills/tern-worktrees`. A folder that is not a symbolic link at the new path gives `path_conflict`, as at the other link paths
- Offer to remove the skill link of earlier versions at `~/.omp/agent/skills/tern-worktrees`. `tern-wt setup` reports it as `oldSkillLink`, and the plugin toasts it and asks to remove it or keep it. After Keep, it does not ask again. `tern-wt setup --remove-old-skill-link` removes the link and keeps its target
- Add the worktree widget, `tern-worktrees/worktree`. It shows the branch and the number of changed files of the worktree of the focused pane, as the worktree segment does. Add it to the Tern widget bar with `Edit widgets…`. In Tern 0.9.40, the worktree segment shows only in the Plugin segments widget of the bar
- Refresh the worktree index and the worktree rows when an agent ends its turn in a pane. Before, the number of changed files of a worktree stayed the same until a pane got focus or a shell command completed
- Add `Refresh list` to the branch picker, after `Other repo…`. It fetches the branches and pull requests and opens the picker again with the new list, or opens the new list at once when the background refresh found changes before. A failed refresh opens the last list again. The `Branches refreshed: reopen to see changes` toast changes to `Branches changed: select Refresh list`. Before, you closed and reopened the picker to see a new list
- Make each new worktree of `create` an ovnfs copy-on-write checkout when `ovnfs` is found. The options file key `checkout` turns this on with `auto`, the default. With `"linked"`, `create` makes linked worktrees and no command starts an ovnfs process. Linked worktrees, relocation and omp-owned worktrees stay as they are. `create` writes no branch into the main checkout, and an ovnfs error gives `ovnfs_failed`. The checkout name is lowercase, with `-` for each character that ovnfs refuses. `tern-wt` finds the ovnfs that Tern installs in `~/Library/Application Support/Tern/ovnfs/bin`, also when Tern starts from the Dock
- Add `kind` to the output of `create`: `linked` for a linked worktree, `checkout` for a checkout, and null for the main checkout
- List each managed checkout in `list`, with `kind: "checkout"`. Add `kind` to each row and `checkoutRoot`, the mount folder of ovnfs, to the output
- In `branches`, add `kind` to each entry of `worktrees`, and list the managed checkouts there. Add the branch of a managed checkout that the main checkout and `origin` do not have
- Resolve a folder in an ovnfs checkout to the main checkout of the folder that ovnfs opened it on, in `resolve`, `branches --repo`, `list --repo` and the session of a new worktree tab. When `ovnfs ls` fails, these commands fail with `ovnfs_failed`. When only `ovnfs status` fails, `list` adds the warning `ovnfs status failed:` and gives the folder of the first checkout as `checkoutRoot`
- Add `create --issue <url|#n|n>`. It names the branch from the issue (`fix/<n>-…` or `feat/<n>-…`) and reuses a branch that has the issue, also the branch that the HEAD of a managed checkout is on, and the name of the checkout does not count. When git cannot read the `ternIssue` of such a branch, it gives `git_failed`. It records the issue URL in `branch.<branch>.ternIssue` and opens the worktree tab. `--suggest` prints the name and changes nothing. A missing clone gives `not_cloned`. Add the `issueBranch.fixLabels` key, the `issue-ref` command and `origin` in `resolve`. `issue-ref` reads its text from its argument, or from standard input with `--stdin`. Before, agents made up the branch name for issue work
- Add `From issue…` to the branch picker as the second row, after `New branch…`. Add `New worktree from issue` to the palette (`plugin.tern-worktrees.from-issue`). The issue prompt starts with the clipboard text when it holds an issue URL. The plugin gives the clipboard text to `tern-wt issue-ref --stdin` on standard input, so `ps` does not show it. You then edit or accept the suggested branch. For an issue in a different repository, the plugin uses an open session of that repository, or offers `Clone <owner>/<repo>`. Before, you made up the branch name in `New branch…`
- Tear down a checkout with `remove`. It stops with `dirty_worktree` on each commit that only the checkout holds (`unpushed <commit>`), and on each stash entry that only the checkout holds (`stash <commit>`). Such a commit is in the history of the `HEAD`, a branch or a tag of the checkout, and not in the history of a remote-tracking branch of the checkout after a `git fetch --prune origin` in the checkout, and the main checkout does not hold it. The commits and stash entries that the checkout got from the main checkout when it opened do not count. `remove` then runs `ovnfs rm`. It writes nothing to the main checkout except the delete of the local branch of that name, when the teardown policy says so and the checkout holds the tip of that branch. A checkout that `tern-wt` did not open gives `not_managed`
- Treat a managed checkout as a worktree in the Tern window. A tab, pane or working directory in the checkout root that is not in the worktree index refreshes the index. The close of its tab opens the teardown picker. For a checkout, Tear down names the branch in the main checkout, and the Force delete detail reads `discards uncommitted work and unpushed commits`
- Finish a checkout that a stopped `create` left. Before, the next `create` of that branch failed with `path_conflict`. The next `create` finishes that checkout when the checkout holds no work to lose. While a `create` opens or finishes a checkout, a second `create` of it gives `path_conflict`. When `create` cannot remove a checkout after a failed branch step, its error message tells the user to run `create` again or to remove the checkout. A left checkout can have a remote-tracking start ref with a commit that the main checkout does not hold, after a fetch of `origin` in the checkout that failed, or on a different remote. Then the error message names the ref and the commit, and tells the user to push that commit, then to remove the checkout

### Fix

- Find Bun installed through Vite+ or mise when Tern starts from the Dock. Before, `tern-wt` gave `bun not found` and the window showed `Setup failed: bun not found`. The mise shim comes last, so a shim with no Bun version cannot hide a working Bun
- Run at most 8 git reads at a time in `list`, `repos` and `resolve`. Before, `list --all` started the git reads of each worktree in the worktree root at once
- Do not count ignored Python tool caches, virtual environments and TypeScript build info as hard-to-rebuild files. Before, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__`, `.venv` and `*.tsbuildinfo` stopped worktree removal without `--force`, and Relocate copied them into the worktree it made again (#104)
- Accept a directory given as `~` or `~/…` in `tern-wt resolve`, and give it back in `dir` as passed. Before, `root` was null for it, so a pane whose folder Tern gave as `~/…` belonged to no repository
- Show the worktree segment and open the teardown picker for a pane whose folder Tern gives as `~/…`. Before, only the spawn filter expanded `~`, so such a pane got the worktree variables but no segment, and its close opened no picker
- Do not read each file in an ignored folder of build, install or tool output. Before, `remove` and Relocate read each file in `node_modules` to find work to lose. An ignored folder that `tern-wt` cannot read stops the teardown as one entry. `tern-wt` needs git 2.32 or a newer version
- Let a worktree go when `HEAD` of the main checkout records the commit of its submodule, or a commit after it. An example is a release tag that no remote branch holds. Before, `remove` and Relocate stopped with `dirty_worktree`. The check fetches nothing, and a tag alone does not keep a commit. `tern-wt` needs git 2.36 or a newer version (#103)
- Stop `remove` and Relocate on files in a submodule folder that is not initialized, at each depth. Before, git did not list these files, so a teardown deleted them and Relocate left them behind. A copy with the same bytes in the main checkout does not stop a teardown
- Refuse `tern-wt remove` with `busy_tabs` when a pane in the worktree runs a program other than its idle shell, or a job in the background, also with `--force`. Pass `--close-busy-tabs` after the user agrees. The pane that runs this `tern-wt remove` passes only when it is a shell that runs nothing else, and it stays open with a warning. The Carly `remove` export gets `closeBusyTabs` as its third argument. Before, `remove` closed a running agent without a warning (#105)
- Open the branch picker for the repository of the pane with the focus, from the hotkey and the worktree segment. A pane with no working directory uses its agent's directory, then a different pane of its tab. Before, the picker opened for the first repository of the session, so `New branch…` could make a worktree in a different repository
- Make a tab from a different Tern window a worktree tab when one of its panes gets focus. The two windows show the same session. Before, the close of that tab could open no teardown picker
- Accept a main checkout that keeps its git folder elsewhere, as `git clone --separate-git-dir` makes it, in `resolve`, `branches`, `list --repo`, `create`, `repos` and `clone`. Before, these gave `not_a_repo`, `root: null` or `path_conflict`. `create` opens a branch that the main checkout holds in the main checkout itself. It refuses a linked worktree with `not_managed`, because `list` and `remove` could not find it. A submodule folder is still not a repository. A bare repository named `.git`, and the folder that holds it, give `not_a_repo` or `root: null`, because a bare repository has no main checkout. Before, they gave the folder that holds the bare repository
- Restructure the agent skill into the sections `When to use`, `Rules`, `Output`, `Commands`, `Error codes`, `Options file` and `Environment`, and correct it. Only `create`, `remove`, `list`, `branches` and `repos` give `warnings`. `resolve` gives a null `owner` for a repository without a GitHub `origin`. `remove` gives `not_managed` also for a path that is not in the worktree root and for the main checkout. A temporary copy with no tab goes to `ovnfs new`, not to `tern-wt`. Run `omp worktree clear --dry-run` before `omp worktree clear`, and do not run `omp worktree clear --all`. Before, the skill told agents to read `warnings` from each command and gave only an omp-owned worktree as a cause of `not_managed`. It also sent all worktree work to `tern-wt`
- When Relocate makes a worktree again, copy an ignored folder that holds a repository of its own whole. List it in `carried` with a trailing `/`. Before, Relocate failed with a copy error

### Config

- Use Tern 0.9.40 or a newer version, with its types in `types/tern.d.luau`

## [0.3.2](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.3.2 "2026-10-14")

### Fix

- Learn the worktree root from each `tern-wt list --all` answer in the Tern window. Before, the first answer could fail, or the plugin could drop it. Then a new worktree in the root did not refresh the worktree index until the next window start
- Pass a branch to `create` as one `--branch=<name>` argument from the worktree rows and the Carly `create` export, as the branch picker does. Before, a branch name that starts with `-` gave a parse error, not `bad branch name`
- Show `tern-wt failed` when a `tern-wt` run fails with no error envelope and no standard error output. Before, the error toast and the Carly error had an empty message
- Reuse the clone in the clone root when its `origin` names the same GitHub repository with different uppercase and lowercase letters. Before, a second `tern-wt clone OCTOCAT/hello-world` gave `path_conflict`, because `gh repo clone` writes the letters that GitHub uses into `origin`. `repos` then also gives the clone as `local` when the letters of its `origin` are not the letters of GitHub

## [0.3.1](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.3.1 "2026-10-13")

### Feature

- Add `warnings` to the output of `list`. It names each worktree whose changes git could not count, with the git error

### Fix

- Open a new worktree tab in the session that has a pane in the main checkout of the repository. Without such a session, use the session with the name of the repository. Without that session, use a session with a pane in the repository. Before, the first pane of each session gave its repository. Thus a session whose first tab was in a linked worktree got the tab
- In omp clone mode, fix the submodules that the clone copied. Before, the copied `.git` file of each submodule pointed to no git folder, so `git status` failed in the worktree. `create` copies the submodule git folders of the main checkout into the git folder of the worktree. It then deletes the broken `.git` files and runs `git submodule update`. Each submodule is then at the recorded commit, and the files of the clone stay. When the copy fails, `create` gives a `submodule repair failed:` warning and keeps the worktree
- Do not fail `list` when git cannot count the changes of one worktree, for example because of a broken submodule `.git` file. That worktree stays in the output with the count without its submodules, or 0. Before, one broken worktree failed `list --all`, and the worktree index of the window stopped its updates

## [0.3.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.3.0 "2026-10-13")

### Feature

- Make `tern plugin install github.com/riicodespretty/tern-worktrees` the one install route. Each time the plugin loads in a Tern window, also after an install into an open window, it runs `tern-wt setup`, which links `~/.local/bin/tern-wt` and the omp skill to the installed copy of the plugin. A `Linked tern-wt and the tern-worktrees skill` toast shows when a link changes, and a `Setup failed: …` toast shows when `setup` fails
- Stop linking the Tern plugin in `tern-wt setup`. Its output has no `plugin` field, and a copied install of the plugin no longer gives `path_conflict`
- Give `kept`, not `path_conflict`, when a second `tern-wt setup` that runs at the same time makes the same link first
- Open the main checkout when the picked branch or the head branch of `--pr` is checked out there. Before, `create` failed with `branch_in_main_checkout`, which is gone. `create` gives `owner: "main"` and the status `reused`, and `--relocate` does not move the main checkout. The plugin focuses or opens its tab with an `Opening main checkout…` toast, then an `Opened main checkout` toast. It writes no worktree index entry for it, so its close opens no teardown picker

### Fix

- Show the `Deleting worktree <branch>…` toast for Tear down and Retry, not only for Force delete

## [0.2.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.2.0 "2026-10-13")

### Feature

- Add `tern-wt config`, which prints the options file with each default filled in
- Add `owner`, `tern` or `omp`, to the output of `create`
- Add `changes` and `hardToRebuild` to the `dirty_worktree` error of `remove` and Relocate. `files` stays the same
- Add `prsFailed` to the output of `branches`. It is true when `gh pr list` failed
- Add `branchKept` to the output of `remove`: `policy`, `not_merged` or `not_deleted` when `remove` kept the branch, else null
- Add `repo`, the main checkout of the removed worktree, to the output of `remove`
- Show and update the pull request rows after each open of the branch picker, also with `git.auto_fetch_minutes` 0

### Fix

- Read the teardown policy of the close-tab picker from `tern-wt config`. An invalid options file gives no detail line, not a policy that the CLI rejects
- Get the worktree root only from the CLI in the Tern window. With omp installed, the window no longer uses `~/.tern-wt/worktrees` before the first `tern-wt list --all` answers
- Count a tab that `tern-wt create` opened from a shell as a worktree tab after one refresh. Its close then offers the teardown picker
- Run one `branches` at a time for each repository, which the worktree rows and the branch picker share. A create or a teardown refreshes only the repository of its worktree
- Start a new `branches` or `list --all` when Tern dropped the answer of the last one for 120 s. Before, the worktree rows and the worktree index stopped their refreshes until the plugin reloaded
- Open a new worktree tab in the oldest session of its repository when two or more sessions show that repository. Before, the order of a Luau table selected the session
- Show no `worktree` text for the branch of the main checkout, in the branch picker and on its worktree row. Each entry of `worktrees` in the `branches` output has `main`, which is true for the main checkout
- Run `resolve` again when `create` answers, as the Carly `create` export did. This applies to a create from the branch picker, a worktree row, Relocate and New branch. Thus a repository session that opened after the window started gets the tab, and no second session opens for that repository. When the tab step raises, the plugin still refreshes the worktree rows and shows the `Created worktree` or `Reused worktree` toast with `tab not opened: <error>`. The `Setup not run: …` toast shows after the success toast, so the success toast no longer replaces it
- Open no tab when the new tab of a new or empty session is missing. Before, the plugin tried a switch, a parked-pane move and one more tab
- Give no `staging` in the Relocate error when the staging step fails and the second lock also fails. Before, that error named the staging folder

### Config

- Run the mutation tests in CI only for a push to `main` and for a pull request into `main`

## [0.1.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.1.0 "2026-10-10")

### Feature

- Add the `tern-worktrees` Tern plugin in `plugin.toml`, `window.luau` and `host.luau`. `cmd+shift+w` opens the branch picker of the current repository. The branch or pull request that you pick opens as a worktree tab in the session of its repository
- Add the `tern-wt` CLI in `src/` with the commands `create`, `remove`, `list`, `branches`, `resolve`, `repos`, `clone`, `new-repo` and `setup`. Each command prints one JSON object, and each failure exits 1 with an error code
- Add the `tern-worktrees` omp skill in `skills/tern-worktrees/SKILL.md`, the CLI reference that agents follow
- Give Carly the plugin exports `create`, `list` and `remove`, which run the CLI commands of the same names
- Show a worktree row for each branch and each open pull request in the `Worktrees` group of the command palette
- Refresh the worktree rows from local refs when a pane gets focus, when a shell command ends and after a create or remove, and fetch `origin` at most one time in each `git.auto_fetch_minutes` interval
- Add `branches --offline`, which reads only local refs
- Add `Other repo…` to select a different repository: a repository of an open session, a GitHub repository, or a new GitHub repository. `tern-wt` clones a GitHub repository to the clone root
- Offer Relocate when the worktree of the branch is not in the worktree root. When git refuses the move, make the worktree again in the root. Do this only when the first worktree has no work to lose
- Offer Keep worktree (Enter), Tear down (`⌫`) and Cancel (Escape) when you close a worktree tab, and Retry, Force delete (`⌘⌫`) and Cancel when the teardown fails
- Apply the teardown policy of the options file to the branch: `worktree`, `worktree+merged-branch` (the default) or `worktree+branch`
- Read the options file `config.json` with the keys `teardown`, `cloneRoot` and `hotkeys.new`, and fail each command with `config_invalid` for an incorrect file
- Share the omp worktree root when omp is on `PATH` and `TERN_WT_HOME` is not set, and make new worktrees with `omp worktree add` when the omp setting `worktree.clone` is true
- Open an omp-owned worktree where it is, and reuse the `pr-<n>` checkout of omp for `create --pr <n>`
- Link the plugin, the CLI and the skill with `tern-wt setup`

### Enhancement

- Open each dialog where the command palette opens, with the look, the keys and the theme of the palette
- Bring back a parked worktree pane (Tern 0.6 or a newer version) as a tab with the name of the branch, in the session of its repository. Make that session when none is open
- List at most 10 files in the Teardown failed dialog, and put the hard-to-rebuild files first
- Name the worktree in the toasts of a create and a teardown, and give the outcome of the branch first in the warnings

### Fix

- Stop `remove` and Relocate from deleting submodule commits that no remote holds and hidden files
- Stop a teardown on an ignored file that is hard to rebuild, for example `.env` or `*.pem`. Copy these files into a worktree that Relocate makes again
- Validate the repository slugs and the clone root, and check all the links before `setup` changes one of them
- Close worktree tabs through the guarded close of Tern
- Drop only the stale record of the branch in `create`, not each stale worktree
- List the local branches that are not on `origin` adjacent to the `origin` branches
- Open one picker at a time, and close the stale dialog panes after a reload of the window half
- Fail with `omp_failed` when omp is on disk but `omp config list --json` fails, and do not use a different worktree root

### Config

- Build the CLI on the Vite+ toolchain with Bun 1.4.2, Oxlint and Oxfmt. Check the Luau files with StyLua and `luau-lsp`
- Gate CI on 100% test coverage and a 100% Stryker mutation score, and run the mutation tests apart from the real home folder and Tern
- Run `vp run smoke` against a Tern daemon of its own
- Lint the prose with vale and the Simplify ASD-STE100 rules
- Publish `docs/` to the GitHub wiki, and bring wiki edits back into `docs/` as a pull request
- Release with git flow from the settings in `.gitflow`

### Docs

- Document the install, the usage, the options file, omp and the CLI in `README.md`
- Document the design in `docs/README.md` and the terms in `docs/GLOSSARY.md`, and add the agent docs in `docs/agents/`
- Add the coding standards in `CODING_STANDARDS.md`
