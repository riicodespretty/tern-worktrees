# Decisions

Each row is a design decision in force, why the project made it, and the event that makes it worth a new look. A change that goes against a row changes the row in the same pull request. The ADR files at the tag `0.4.3` hold the history of the rows that came from them.

## Structure

| Decision | Why | Reopen when |
| --- | --- | --- |
| `create` and `remove` are facts, a pure plan and a runner: `facts.ts` starts each read at the same time, `plan.ts` returns the steps, and `runPlan` in `src/core/plan.ts` runs them. Lint keeps `node:fs`, `node:child_process` and `proc.ts` out of each `plan.ts`. | Each decision gets a table test with no process, and each read runs once. | A command needs a read that depends on a step of its own plan. |
| Each step has its own `undo`. When step k fails, `runPlan` runs the `undo` of the steps before it in reverse order, then the fallback. | An undo of the failed step itself can move the worktree of a different `create`. | Do not reopen without a new race analysis. |
| `tool(program, code)` in `src/core/proc/proc.ts` starts each process, and one semaphore lets at most 8 child processes run. | One location holds the limit, the error code and the environment of a process. | A command needs more than 8 processes at the same time to meet a time target. |
| A write error on the standard input of a child does not count. | The exit code of the child carries the failure. | A tool exits 0 after it did not get its input. |
| The `FIELDS` table of `src/config/config.ts` reads the options file. Its order sets the first error and the key order of `config`. | One loop gives each key the same checks and the same `<file>: <key>: <reason>` text. | A key needs a check that reads a second key. |
| The command table of `src/cli/usage.ts` gives the dispatch, the usage text and the headings of `SKILL.md`. | A test compares one source with the skill. | Do not reopen. |
| `main` and each command read the options file. No function passes it down. | `main` checks the file before each command, and a command reads it once more for its values. | A user sees the effect of a file that changed during one command. |
| Relocation is `relocate` in `src/worktree/relocate.ts`. The tab and the setup typing stay in `src/commands/create/tab.ts`. | Relocate has its own refusal rules. The tab steps have one caller. | A second command starts a relocation. |
| The reads of work to lose (`ignoredEntries`, `unpushedCommits`, `submodules`) stay in `src/git/`, and `work-to-lose.ts` holds the rules. | The `lines` helper stays private to `src/git/`. | `work-to-lose.ts` is the only caller of the three and `lines` has no other caller. |
| `readOrigin` runs `git remote get-url origin`. `parseGithubUrl` and `parseRepoRef` share no helper. | `get-url` expands `url.<base>.insteadOf`, and `git config --get` does not. The two parsers share one line. | A third parser makes the same `{ name, owner }` value. |
| `create` keeps the two fields `forkPr` and `ompPrBranch`, and `repoKey` stays one exported key function. | A `fork: boolean` lets a fork with no pull request through, and a `sameRepo(a, b)` keeps a mutant that no test kills. | Stryker can kill each mutant of the boolean form. |
| `repoRoot` and `checkoutAt` in `src/git/layout/layout.ts` stay two functions. | `repoRoot` needs no real path on disk. `checkoutAt` compares real paths. | Each caller of `repoRoot` can give a folder that is on disk. |
| `bin/tern-wt` starts no helper process: it runs `readlink` only for a symbolic link. | Each process costs start time on each call. | Do not reopen. |
| On macOS, when the first `git` on `PATH` is the shim `/usr/bin/git`, the CLI runs the git of the developer folder that the shim selects (`DEVELOPER_DIR`, the `xcode-select` link, `Xcode.app`, the Command Line Tools), found without a process. | The shim adds about 6 ms to each git start. Hooks then do not get `SDKROOT`, `CPATH`, `LIBRARY_PATH` and `MANPATH` from the shim. | A hook needs those variables. |

## Speed

| Decision | Why | Reopen when |
| --- | --- | --- |
| `tern-wt serve` runs requests from standard input in one process, and the plugin keeps one `serve` child for each window. The Carly exports run one process for each call. | A Bun start costs about 25 ms for each call. `tern.process.spawn` raises an error in the VM of Carly. | The VM of Carly gets `spawn`. |
| `serve` keeps no cache: each request reads its facts again. | No answer can be stale. | Do not reopen. |
| A plugin call with no answer after 120 s fails and retires the `serve` child, and the next call starts a new one. At `unload`, the window half closes the standard input of the child, so a request in flight finishes. | A child that does not answer holds each subsequent call. A kill can stop a `remove` between two steps. | Do not reopen. |
| `create --branch` skips the fetch while `FETCH_HEAD` is younger than 120 s, is not empty, and names the origin URL as git writes it: with no user part, no trailing `/` and no `.git`. `--pr` and `--issue` always fetch. | One fetch costs about 3 s, and the branch picker fetched just before the pick. git drops the user part of the URL in `FETCH_HEAD`. | The owner wants no staleness: set `FETCH_FRESH_MS` to 0. |
| `warm` keeps one ready, detached worktree for each repository at `<worktree root>/.pool/<repo>`. `create` claims it with `git worktree move`, then moves it to the branch. Each failure removes the claimed folder and falls back to `git worktree add`. No pool for clone mode, checkouts, submodules and `pool: false`. | A move costs the same for each size of repository. An add copies each file. | git gets a fast add. |
| `warm` holds the git worktree lock `tern-wt warm <pid>` while it writes, and it gets the lock of a stopped process. It unlocks only its own lock. It refreshes the pool index one second after its last write. | `git worktree move` refuses a locked worktree, and a stale index makes the first `git status` read each file. A lock of the user stays. | Do not reopen. |
| The folder name of the repository is the key of the pool. A claimed worktree keeps the admin folder name of the pool in `.git/worktrees`. | The name needs no read. | Two repositories with one folder name share a root. |
| `remove` detaches a linked worktree, moves it to `<worktree root>/.trash/<uuid>`, and a background sweep deletes it. Git accepts a move of a dirty worktree, so `remove` checks the work and `HEAD` again after the move. Work found then moves the worktree back and gives the same `dirty_worktree` refusal as the check before the move. | A move costs the same for each size. A delete waits for each file. The user gets one refusal for the same work. | git gets a fast remove. |
| The trash entry is locked while it moves back. When a file or folder is at its path again, it stays in `.trash`, locked, and `git_failed` names it. | A sweep does not remove a locked worktree, so no run deletes work that `remove` refused. | Do not reopen. |
| The sweep runs plain `git worktree remove` for the entry of its own run and for each other entry that moved there 60 s or more before (`TRASH_GRACE_MS`), and does not force. `.trash` counts only as a real folder that `remove` can read, and only entries with a UUID name count. | The check of git guards each delete. An entry that git refuses stays with its files. A different run can still check its own entry. | Do not reopen. |
| Locked worktrees, worktrees with submodules, unborn branches and a refused move use plain `git worktree remove`. | git refuses to move them, or the move does not keep their state. | git moves them. |
| `remove` deletes a branch only while it still points at the tip that the merge check tested. | A commit that lands during the teardown stays on its branch: `branchKept: "not_deleted"` with `branch <b> not deleted: it moved during the teardown` (0.4.3 gave `not_merged`). | Do not reopen. |
| The merge check reads the local `origin/HEAD` first. When it is missing, or the tip is not an ancestor of it, `remove` runs `git fetch origin` and `gh pr list` at the same time, then reads the default branch again, as 0.4.3 did. One run fetches each repository at most once. | The usual teardown needs no network. The fetch can give a default branch that the local read did not have. | Do not reopen. |
| `remove --dry-run` runs each local refusal check and no process that writes, no network and no merge check. It drops the warnings of the branch decision. | The plugin closes the tab after the dry run and tears down behind it. A real run can still refuse, and no work goes then. | A refusal needs the network. |
| The plugin opens a tab with no second CLI call when the worktree index knows each pane folder, starts `warm` when the branch picker opens, and runs `config` again only when the text of the options file changed. | Each CLI call waits for a process. | Do not reopen. |
| `list` reads the main checkout of a linked worktree from its `.git` file and `commondir`. One `git rev-parse` gives the layout. `updateSubmodules` starts no process with no `.gitmodules`. | Each process costs start time for each worktree in the output. | Do not reopen. |
| The worktree list reader hides `.pool` and the UUID entries of `.trash`, and `list` skips each dot folder. | Each caller then ignores the two folders with no code of its own. | Do not reopen. |
| ovnfs: `create` uses the listing that it read before the lock in the lock too, and lists once more when `ovnfs new` fails with `exists:`. `git switch` stays in the checkout. | One list less on each create. `git switch` runs the `post-checkout` hook of the repository. | ovnfs can run a hook. |

## Plugin

| Decision | Why | Reopen when |
| --- | --- | --- |
| The window half is `window.luau` plus `--!strict` modules in `lib/`, each of 500 code lines or less. A module runs nothing at its top level, and `lib/state.luau` holds the hooks that break the 2 `require` cycles. | One file of 2465 lines met no lint limit. Fact `R1` of [ovnfs-facts.md](ovnfs-facts.md) shows the load cost. | A window load passes the 50 ms budget. |
| The worktree index and the branch picker cache keep their own rule for one run at a time. | Only the timeout check is the same. The queue rules are different. | The queue rules become the same. |
| The update of the map of worktree tabs after a `list --all` answer requests no `list --all`. | A pane in `<root>/<repo>` then starts no new `list --all` each 2 s. | Do not reopen. |
| The CLI gives no typed fields for the `setup not run:` and `tab not opened:` causes, and the `Creating` or `Reusing` toast is a guess of the plugin. | The plugin passes `--no-tab` and parses neither text. | The plugin stops passing `--no-tab`. |
| The Tern contract is the upstream type file `app/tern-plugins/types/tern.d.luau` of [stencil-hq/tern](https://github.com/stencil-hq/tern) at the version that `scripts/check-luau.sh` pins. | Tern is open source, and the file is its own record of the plugin API. | A Tern release changes the API: move the pin. |
| Each download of the setup, the Tern types, the Luau tools and the Vale packages, is pinned by a commit or a sha256 sum. | A moved tag or a changed release file cannot change a gate without a commit. | Do not reopen. |

## Tests

| Decision | Why | Reopen when |
| --- | --- | --- |
| Scenario tests copy template repositories that one Vitest `globalSetup` builds for the run, call `main` in the process, and run real git. `gh`, `omp`, `ovnfs`, `tern`, `ps` and `pgrep` are fakes in the test process. | A fake git hides the behavior that the test checks. The other tools touch the machine or the network. | Do not reopen for git. |
| Pure plans and parsers get table tests. One black-box file, `test/contract.blackbox.test.ts`, starts `bin/tern-wt` for one success row and one error row of each command. | The process boundary adds only the exit code, the streams and the launcher. | A behavior shows only through a process. |
| One incremental mutation job runs for each push to `develop`. A full run runs for each release branch and each week. | The incremental file skips the mutants that no change touched. | A full run needs more than 10 minutes. |
| Production code has no parameter and no export that only a test uses: tests set env vars and files. The one exception is `gitProgram(platform, env, disk)` in `src/core/proc/proc.ts`, which gets its inputs as parameters. | A seam for tests is code that production does not run. Only parameters let the Linux CI test the macOS rule of `gitProgram`. | CI runs the tests on macOS. |
| `GIT_CEILING_DIRECTORIES` is set for each test worker. The test itself selects a skip that depends on the installed git. A module-level constant moves into its function. | A mutant that drops a folder argument cannot run git in this repository. A skip of a file hides the case from Stryker. Stryker tests a mutant of a module constant only against the first test of a file. | Stryker changes how it runs static mutants. |
