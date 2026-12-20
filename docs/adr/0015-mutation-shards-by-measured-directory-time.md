# ADR-0015: Mutation shards name directories, balanced by measured time

Status: Accepted

## Decision

The `mutation` job of `.github/workflows/ci.yml` runs 15 shard jobs. Each shard names directories of `src/` only, in one of 2 glob forms: `src/<dir>/*.ts` or `src/<dir>/**/*.ts`. A shard names no single file, no line range and no negation. The CI step adds `!src/**/test/**` to the globs of each shard, so no shard mutates a test.

The shards are balanced with trial runs on CI, not with counts of mutants and not with an estimate. A candidate matrix goes on 3 branches `ci-probe/<name>-run1` to `ci-probe/<name>-run3`, and each branch starts one run with `gh workflow run ci.yml --ref <branch>`. The time of a shard is the mean of its job seconds over all runs with the same globs, at least 3. The time of a shard does not depend on the other shards, so the runs of an earlier layout count too. A move goes from the shard with the largest mean to the shard with the smallest mean, only when the larger mean is more than about 15% above the smaller. The branches are deleted after the last run.

Some directories are slow together, so they stay in different shards:

- `src/worktree/*.ts` and `src/core/*.ts`.
- `src/github/` and `src/config/paths/`.
- `src/config/*.ts` and `src/config/paths/`.

When the files of one directory must go into different shards, some of its files move into a new subdirectory. A file that alone is too slow for a shard is split into 2 or 3 files. A moved or split declaration keeps its text. A split changes only import and export lines, and adds the doc comment that the lint rule needs on a new export. These directories are there because of a shard:

- `src/git/commits/` holds `history.ts` of `src/git/`.
- `src/git/layout/` holds `layout.ts` of `src/git/`.
- `src/git/submodules/` holds `submodules.ts` of `src/git/commits/`.
- `src/git/submodules/gitlinks/` holds the submodule entry reads of `src/git/submodules/submodules.ts`.
- `src/git/worktrees/` holds the worktree reads of `src/git/git.ts`.
- `src/core/proc/` holds `proc.ts` of `src/core/`.
- `src/core/repo-ref/` holds `repo-ref.ts` of `src/core/`.
- `src/core/repo-ref/name-with-owner/` holds the pattern `NAME_WITH_OWNER` of `src/core/repo-ref/repo-ref.ts`.
- `src/config/paths/` holds `paths.ts` of `src/config/`.
- `src/commands/create/place/` holds `place.ts` of `src/commands/create/`.
- `src/commands/create/place/add/` holds the target and add steps of `src/commands/create/place/place.ts`.
- `src/worktree/own-commits/` holds the file compare and the commit reads of `src/worktree/work-to-lose.ts`.

The current layout puts `src/worktree/own-commits/` into the shard of `src/commands/create/*.ts`, apart from `src/worktree/*.ts`, for balance only. It puts `src/core/repo-ref/name-with-owner/` into the shard of `src/core/repo-ref/`, and `src/git/submodules/gitlinks/` into the shard of `src/core/proc/`.

The mutation run has only the `whitebox` Vitest project. `vitest.config.ts` drops the `blackbox` and `repo` projects when `STRYKER_MUTATOR_WORKER` is set, and the shard jobs install no Luau tool. A white-box test can use a fake timer. A black-box test uses no fake timer: it awaits the operation or a signal of a real process.

The shard jobs and the job `Mutation testing` run for a push to `develop`, and for a manual run (`workflow_dispatch`) of a branch other than `wiki-sync`, `release/**` and `hotfix/**`. They do not run for a pull request, for `release/**`, for `hotfix/**` or for a push to `main`. The job `Mutation testing` needs the 15 shard jobs, runs also when a shard fails, and is green only when each shard is green. It merges the 15 reports into one summary.

The gate job runs on each run of `ci.yml`, because GitHub counts a skipped job as green for a check that a ruleset needs. It waits for `ci` and `Mutation testing` and gives the result for the branch. A push run and a manual run give it the name `Release gate`, and a pull request run gives it the name `Pull request gate`. Thus a commit that only a pull request into `develop` tested has no `Release gate` check.

On `release/**` the gate runs no test. `scripts/release-paths.sh` fails when the branch changed a file other than a `*.md` file and `plugin.toml` after it left `develop`. A rename counts with the path before and the path after it. Thus a fix on a release branch goes into `develop` first. Then `scripts/release-gate.sh` waits for the run of `ci.yml` on `develop` of the commit where the branch left `develop`. When it finds no run, it looks again at an interval of 10 s, at most 12 times. It passes only when the newest `Mutation testing` check run of that commit that did not skip is green. On `hotfix/**` the job `ci` runs, and the gate follows it. On `develop` and each other branch it follows `Mutation testing` of the same run, and for a pull request into `develop` it follows `ci`. On `wiki-sync` it passes only when the branch changed only `docs/` after it left `main`. A pull request into `main` needs the check `Release gate`, so a release starts only from a `develop` commit with a green mutation run. The limit: a manual run of a feature branch gives `Release gate` from its own mutation run.

`test/ci/mutation-shards.test.ts` fails when a shard names a glob of a different form, when a source file is in no shard or in 2 shards, or when the shard numbers of the matrix are not the same as those of its `include` entries. `test/ci/release-gate.test.ts` fails when a job runs for a different event or branch, when the gate job can skip, when it has a different name for an event, or when its step gives a different result for a branch. `test/ci/release-paths.test.ts` fails when `scripts/release-paths.sh` permits a different path for a release branch or for `wiki-sync`, also after a rename.

## Why

The single job ran for 66 min, and it was the critical path of a release: a pull request into `main` waited for a green `Mutation testing` check.

A count of mutants does not predict the time of a shard. Shard 1 (`src/core/proc/` and `src/git/submodules/gitlinks/`) has 76 mutants, and its job seconds have a mean of 177 s in 6 runs. Shard 2 has 488 mutants and a mean of 200 s in 6 runs. `src/config/paths/paths.ts` has 232 mutants, and its shard job alone ran for 176 s in trial A and 113 s in trial C.

An estimate does not predict the time of a shard. Two layouts came from estimates, and the two estimates were incorrect:

- The first 15-shard layout came from a probe that ran one CI job for each source file. In run `50498993347`, its shard jobs ran for 167 to 327 s.
- The second 15-shard layout came from the `duration` of each mutant in the Stryker reports of run `50498993347`. The estimate of a file was the sum of the `duration` values of its mutants divided by 2.6, because 4 Stryker workers run at the same time.

The estimate of the second layout gave each shard 110 to 173 s of mutant time. In run `50500989901`, its shard jobs ran for 89 to 488 s. Shard 14 (`src/github/` and `src/config/paths/`) had an estimate of 144 s, and its job ran for 488 s. Shard 2 (`src/config/*.ts` alone) had an estimate of 157 s, and its job ran for 89 s. The estimates were incorrect for 2 causes.

### Cause 1: the time of a file depends on the other files of its shard

A static mutant is in code that runs when the module loads, for example a constant at the top of a module. Stryker cannot link a static mutant to single tests. Thus it runs the tests of the whole dry run of the shard for the mutant, until the first test fails. The cost of a static mutant thus becomes larger with each test that the other files of the shard bring.

The sums that follow add the `duration` values of the mutants in the Stryker report of a shard:

- The 28 static mutants of `src/config/config.ts`, for example in `TEARDOWNS`, `CHECKOUT_MODES` and `DEFAULT_NEW_TAB_HOTKEYS`, summed to 392 s in a shard with `paths.ts` and `src/commands/setup/` (run `50498993347`). With `src/config/*.ts` alone, they summed to 1 s (run `50500989901`).
- The 10 static mutants of `src/github/issue.ts` summed to 410 s, 41 s each, in a shard with `src/config/paths/` (run `50500989901`).
- `src/worktree/*.ts` has 19 static mutants in `work-to-lose.ts`. Its shard job ran for 143 s alone (run `50500989901`), for 299 s with `src/core/*.ts` (trial B), and for 310 s with `src/core/*.ts` and `src/git/submodules/*.ts` (trial A).

Thus a probe of one file, or the `duration` values of a different layout, do not give the time of a file in a new layout.

These files have 10 or more static mutants in run `50498993347`. Their time changes the most with the other files of the shard:

| File | Mutants | Static mutants |
| --- | --- | --- |
| `src/config/config.ts` | 233 | 28 |
| `src/core/repo-ref/repo-ref.ts`, before the split of `NAME_WITH_OWNER` | 67 | 20 |
| `src/config/paths/paths.ts` | 232 | 20 |
| `src/worktree/work-to-lose.ts` | 94 | 19 |
| `src/ovnfs/ovnfs.ts` | 152 | 14 |
| `src/commands/remove/tabs.ts` | 126 | 13 |
| `src/tern/tern.ts` | 135 | 13 |
| `src/github/issue.ts` | 278 | 10 |

### Cause 2: the same shard has a different time in each run

With the same globs, the longest job of a shard ran for as much as 2 times its shortest job. The table gives the job seconds in the trial runs A, B and C and in run `50503773311` of the 15 shards of commit `5d209b6`. The times of `src/core/proc/` are from before the fix of `proc.ts`:

| Directories | Trial A | Trial B | Trial C | `5d209b6` |
| --- | --- | --- | --- | --- |
| `src/core/proc/` | 241 | 284 | 295 | 290 |
| `src/git/layout/` | 269 | 260 | 142 | 205 |
| `src/ovnfs/` | 187 | 203 | 308 | 218 |
| `src/commands/create/place/*.ts`, `src/tern/` | 235 | 215 | 141 | 218 |
| `src/git/submodules/gitlinks/`, `src/git/*.ts` | 192 | 263 | 177 | 321 |

The cause is the speed of the GitHub runner that a job gets. The dry run of a shard is the Stryker line `Initial test run succeeded`. For `src/worktree/**`, with the same 616 tests, the dry run ran for 42, 44, 68, 73, 80 and 81 s in 6 runs. Over 90 shard jobs, the dry run of a job divided by the median of its shard is 0.57 to 1.54. The standard deviation is 17%. The total time of a job divided by its dry run is almost the same in each run of a shard: 3.6 to 3.8 in the 6 runs of `src/worktree/**`. Thus the runner, not the other shards, changes the time of a shard.

The results of this cause:

- One run cannot rank 2 layouts that are close.
- The mean of 3 runs of a shard still has an error of about 10%.
- From this error alone, the largest of 15 such means divided by the smallest is about 1.4.
- Thus a limit of 1.5 on the means of 3 runs cannot tell a balanced layout from an unbalanced one.
- The mean of a shard uses all runs with the same globs.
- Two shards are compared only when the larger mean is more than about 15% above the smaller.

### The layout history

Each row is one run of `ci.yml`. The column "Last shard" gives the seconds from the start of the run to the end of its last shard job. The column "Run" gives the seconds to the end of `Release gate`.

| Layout | Run | Shards | Shard jobs (s) | Last shard (s) | Run (s) |
| --- | --- | --- | --- | --- | --- |
| 10 shards, on `develop` | `50493236325` | 10 | 176 to 392 | 399 | 441 |
| 10 shards, on `develop` | `50494349244` | 10 | 154 to 404 | 412 | 470 |
| First 15-shard layout, from the probe of each file | `50498993347` | 15 | 167 to 327 | 334 | 378 |
| Second 15-shard layout, from the estimate | `50500989901` | 15 | 89 to 488 | 497 | 532 |
| Trial A | `50502048857` | 14 | 141 to 310 | 317 | 355 |
| Trial B | `50502065317` | 15 | 145 to 299 | 504 | 544 |
| Trial C | `50503168225` | 15 | 113 to 308 | 316 | 348 |
| 15 shards of commit `5d209b6` | `50503773311` | 15 | 150 to 321 | 331 | 359 |
| 16 shards of commit `2fa3be7` | `50538241478` | 16 | 130 to 255 | 263 | 294 |
| 15 shards of commit `c49fbaf` | `50600631954` | 15 | 136 to 251 | 259 | 293 |
| The same 15 shards, push run on `develop` (`71f1802`) | `50609126324` | 15 | 130 to 310 | 317 | 354 |

The 10-shard layout came from local measured times of each directory. In trial B, the shard jobs waited for runners, so its last shard job stopped late.

The 15 shards of commit `5d209b6` are trial C with 2 moves:

- The commands `list`, `clone`, `config`, `issue-ref`, `new-repo`, `resolve` and `repos` moved to the shard of `src/git/worktrees/`. In trial C, their shard with `src/core/repo-ref/` and `src/omp/` ran for 274 s, and the shard of `src/git/worktrees/` for 123 s.
- `src/commands/branches/` moved from the shard of `src/git/worktrees/` to the shard of `src/config/paths/`. In trial C, the shard of `src/config/paths/` ran for 113 s.

From the 15 shards of commit `5d209b6` on, each layout ran 3 times. Run `50503773311` of commit `5d209b6` ran alone, and its other 2 runs ran at the same time. Each subsequent layout ran as 3 runs at the same time. These runs waited for runners, so their wall clocks do not compare with a single run. The table gives the smallest and the largest mean of the 3 runs of a shard:

| Layout | Runs | Shards | Means of the shards (s) | Ratio |
| --- | --- | --- | --- | --- |
| 15 shards of commit `5d209b6` | `50503773311`, `50519913374`, `50519916719` | 15 | 167 to 272 | 1.63 |
| Candidate | `50535435924`, `50535444464`, `50535453301` | 15 | 149 to 302 | 2.03 |
| 16 shards of commit `2fa3be7` | `50536924116`, `50536933741`, `50536943528` | 16 | 148 to 245 | 1.65 (1.39 with all runs of the same globs) |
| Candidate of commit `938f6f0`, with `src/worktree/**` in one shard | `50598403480`, `50598410740`, `50598418069` | 15 | 153 to 244 | 1.60 |
| The current 15 shards, commit `c49fbaf` | `50599533994`, `50599544458`, `50599553964` | 15 | 169 to 257 | 1.52 (1.44 with all runs of the same globs) |

The first run of each of the last 2 sets started almost alone. Its last shard job completed 291 s after the start of the run for the candidate of commit `938f6f0`, and 261 s for the current layout.

The candidate had the fix of `proc.ts` and 3 moves:

- `src/git/submodules/gitlinks/` went into the shard of `src/core/proc/`.
- The commands `list`, `clone`, `config`, `issue-ref`, `new-repo`, `resolve` and `repos` went into the shard of `src/config/*.ts`.
- `src/cli/` went into the shard of `src/git/worktrees/`.

The 16 shards of commit `2fa3be7` were the 15 shards of commit `5d209b6` with the fix of `proc.ts` and 2 moves:

- `src/git/submodules/gitlinks/` went into the shard of `src/core/proc/`.
- `src/worktree/own-commits/` and `src/core/repo-ref/name-with-owner/` went into a new shard 16.

In run `50538241478`, a single run of the 16 shards of commit `2fa3be7`, the shard jobs ran for 130 to 255 s. The last shard job completed 263 s after the start of the run, and the run completed after 294 s.

The current layout is the 16 shards of commit `2fa3be7` with 2 moves, after commit `938f6f0` removed the timeout mutants:

- `src/worktree/own-commits/` went into the shard of `src/commands/create/*.ts`.
- `src/core/repo-ref/name-with-owner/` went back into the shard of `src/core/repo-ref/`, and shard 16 is gone.

The candidate of commit `938f6f0` was the same, but with `src/worktree/**` in one shard (mean 244 s) and `src/commands/create/*.ts` alone (mean 153 s).

### The shards

The table gives the job seconds of the 3 runs of the current layout. Most shards had the same globs in the 3 runs of the candidate of commit `938f6f0`. The last 2 columns use all runs with the same globs on the code of commit `938f6f0`, because the time of a shard does not depend on the other shards.

| Shard | Directories | Mutants | Job seconds of the 3 runs | Mean of the 3 runs | Runs with the same globs | Mean of all these runs |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `src/core/proc/`, `src/git/submodules/gitlinks/` | 76 | 252, 170, 142 | 188 | 6 | 177 |
| 2 | `src/config/*.ts`, `src/commands/setup/`, `src/cli/` | 488 | 193, 189, 156 | 179 | 6 | 200 |
| 3 | `src/git/layout/` | 84 | 240, 204, 279 | 241 | 6 | 212 |
| 4 | `src/commands/remove/` | 389 | 144, 248, 167 | 186 | 6 | 207 |
| 5 | `src/ovnfs/` | 381 | 234, 162, 167 | 188 | 6 | 180 |
| 6 | `src/commands/create/place/add/`, `src/git/commits/` | 249 | 181, 256, 230 | 222 | 6 | 223 |
| 7 | `src/commands/create/place/*.ts`, `src/tern/` | 254 | 225, 234, 211 | 223 | 6 | 206 |
| 8 | `src/commands/create/*.ts`, `src/worktree/own-commits/` | 248 | 227, 250, 288 | 255 | 3 | 255 |
| 9 | `src/config/paths/`, `src/commands/branches/` | 350 | 203, 243, 144 | 197 | 6 | 198 |
| 10 | `src/core/repo-ref/`, `src/omp/` | 163 | 251, 211, 308 | 257 | 6 | 236 |
| 11 | `src/git/*.ts` | 151 | 156, 219, 131 | 169 | 6 | 180 |
| 12 | `src/git/worktrees/`, and `list`, `clone`, `config`, `issue-ref`, `new-repo`, `resolve` and `repos` of `src/commands/` | 365 | 191, 209, 150 | 183 | 6 | 202 |
| 13 | `src/worktree/*.ts` | 175 | 211, 237, 234 | 227 | 3 | 227 |
| 14 | `src/github/` | 399 | 225, 180, 216 | 207 | 6 | 196 |
| 15 | `src/git/submodules/*.ts`, `src/core/*.ts` | 110 | 228, 194, 173 | 198 | 6 | 188 |

The shards hold 3882 mutants together, the total of a full run. In each of the 3 runs, the tests killed each of the 3882 mutants. No mutant got a timeout or a runtime error, and no mutant survived.

The largest mean of the 3 runs divided by the smallest is 1.52 (169 to 257 s). With all runs of the same globs, 3 to 6 runs for each shard, it is 1.44 (177 to 255 s). Thus the 3 runs of the layout alone do not meet the limit of 1.5. A check of that limit needs more than 3 runs, because the speed of the runner alone gives a ratio of about 1.4 (cause 2). In one run, the largest shard job was 1.6 to 2.4 times the smallest: 144 to 252 s, 162 to 256 s and 131 to 308 s.

In run `50600631954`, a single run of the current layout, the shard jobs ran for 136 to 251 s. The last shard job completed 259 s after the start of the run, and the run completed after 293 s, against 399 s and 441 s for the 10 shards.

The first push run on `develop`, run `50609126324`, had 3882 mutants, each killed. Its shard jobs ran for 130 to 310 s, the last shard job completed after 317 s, and the run completed after 354 s.

GitHub Actions runs at most 20 jobs at the same time for a free user account, and a matrix has at most 256 jobs. The 15 shard jobs run at the same time. `Mutation testing` starts after them, and `Release gate` after that. No other job of the workflow runs for a push to `develop`.

### The slow mutant of `proc.ts`

Before commit `b390a97`, `run` of `src/core/proc/proc.ts` had `child.stdin.on("error", () => {})`. The `StringLiteral` mutant of `"error"` left an error of standard input with no listener. No test failed then. The Vitest runner of Stryker stopped with `Test runner crashed. Tried twice to restart it`. Thus Stryker ran the 675 covering tests 3 times and reported a `RuntimeError`. In run `50519913374`, 35 of the 36 mutants of the shard completed in about 40 s, and this mutant ran for about 110 s more. That is why the shard of `src/core/proc/` alone ran for 241 to 295 s and looked like the floor of the wall clock.

A call with a callback, `finished(child.stdin, () => {})`, does not help. Stryker 10 has a `CallExpression` mutant that removes a call statement, with the same result.

Since commit `b390a97`, `run` has `const stdinDone = finished(child.stdin).catch(() => {})`, from `node:stream/promises`. It has `await Promise.all([once(child, "close"), stdinDone])` in the `try` that was there before. The behavior is the same: an error of the write to standard input does not change the result. Each mutant of `proc.ts` fails a test: 36 mutants, 36 killed, in the local run and on CI. The total stays 3872, and the run has no `RuntimeError` mutant. The code has no Stryker disable comment. The lint disable comment for the empty function stays, so the count of directives is the same.

Each test uses `run`, so each mutant of `proc.ts` still runs many tests. Shard 1 holds `src/core/proc/` and `src/git/submodules/gitlinks/` (76 mutants), and its mean is 177 s in 6 runs.

### The timeout mutants

Before commit `938f6f0`, 21 mutants stopped as `Timeout`: 14 in `src/worktree/own-commits/` (`own-commits.ts` 5, `same-file.ts` 9), 5 in `src/ovnfs/` (`checkout-place.ts` 3, `ovnfs.ts` 2) and 2 in `src/github/issue.ts`. Each one made a synchronous endless loop. Thus no test could fail, and Stryker waited for `timeoutMS: 30000` of `stryker.config.json` for each mutant. On 4 workers, that is about 160 s over the run.

`src/worktree/**` in one shard ran for 308, 271 and 327 s in the 3 runs of the candidate after commit `5d209b6`. In the 3 runs of the 15 shards of commit `5d209b6`, with the same globs, it ran for 288, 174 and 181 s. Thus the 16 shards of commit `2fa3be7` put `src/worktree/own-commits/` into a shard of its own.

Since commit `938f6f0`, data that one mutation cannot make endless limits each of these loops. The mutant then gives an incorrect result, and a test fails:

- `chooseIssueBranch` of `issue.ts` tries at most `folders.size` names `<base>-2` and up, and one of these names is always free.
- `retainedCommits` of `own-commits.ts` makes the list of the folders above the submodule, and uses the last one that is in the map.
- `sameFile` of `same-file.ts` gives false for files of different sizes. For files of one size, it reads `Math.ceil(size / 65536)` chunks, with one read of each file for each chunk. A short read counts as a difference.
- `sourceDirOf` of `ovnfs.ts` does at most one step for each checkout of the list.
- `holdCheckout` of `checkout-place.ts` gives the text of the stale lock that it removed to its next try.

The change of `holdCheckout` changes its behavior. When the stale lock that it tried to remove is there again with the same text, it gives `path_conflict` and does not remove that lock again.

A change of a loop to recursion does not help. Stryker stops a mutant that runs a statement many more times than the dry run did (its hit limit), and it reports that mutant as `Timeout` too.

Commit `938f6f0` adds 4 tests. The total changed from 3872 to 3882 mutants, because the code of the 5 files changed. `stryker.config.json` keeps `timeoutMS: 30000`, and the code has no Stryker disable comment.

The rule: a mutant that ends as `Timeout` shows a defect of the code shape, not of the time limit. Limit the loop by data, so that a test fails. Do not lower `timeoutMS`. A lower limit makes the mutant end earlier, but no test kills it.

After commit `938f6f0`, `src/worktree/**` in one shard ran for 252, 181 and 299 s, a mean of 244 s. Thus `src/worktree/own-commits/` and `src/worktree/*.ts` do not need to stay apart. The current layout keeps them in different shards for balance only.

### Why `src/core/` has 3 directories

`src/core/` alone set the wall clock of the 10-shard workflow: 878 s and 1083 s. Two of its files are slow for their count of mutants:

- Most white-box tests run a process through `proc.ts`, so Stryker runs hundreds of tests for each mutant of `proc.ts`.
- The 2 regular expressions of `repo-ref.ts` are constants at the top of the module. Each of its 20 static mutants runs all related tests.

A move of `proc.ts` alone kept 911 s in `src/core/`, 7% less, which is below the threshold of 10% for a split. A second move of `repo-ref.ts` keeps only 293 s in `src/core/`, and no core directory then sets the wall clock.

In run `50498993347`, the 11 static mutants of `NAME_WITH_OWNER` in `repo-ref.ts` summed to 284 s, and the 7 static mutants of `GITHUB_URL` to 117 s. Thus the second layout moved `NAME_WITH_OWNER` into a file of its own, in a different shard. The 15 shards of commit `5d209b6` put the 2 files into one shard again. The 16 shards of commit `2fa3be7` put `NAME_WITH_OWNER` into shard 16, with `src/worktree/own-commits/`. The current layout puts the 2 files into shard 10 again, with a mean of 236 s in 6 runs.

### The shard count

The matrix has 15 shards. Shard 16 of commit `2fa3be7` kept the timeout mutants of `src/worktree/own-commits/` apart from `src/worktree/*.ts`. After commit `938f6f0`, no mutant ends as a timeout, so commit `c49fbaf` removed that shard. Trial A had 14 shards, and its last shard job completed after 317 s, against 331 s for 15 shards in run `50503773311`. That difference is smaller than the change of one shard between runs (cause 2), so these runs do not show that 14 or 15 shards is faster. Each shard costs one more job.

### The moved and split files

The first 15-shard layout moved 3 files whole:

- `layout.ts` went from `src/git/` to `src/git/layout/`.
- `submodules.ts` went from `src/git/commits/` to `src/git/submodules/`.
- `place.ts` went from `src/commands/create/` to `src/commands/create/place/`.

The second layout moved 1 file whole: `paths.ts` went from `src/config/` to `src/config/paths/`, with its white-box test.

Each part of a split keeps the declarations of the file before the split. Stryker counted the mutants of each part with no test run.

| Layout | File before the split | Part | Mutants |
| --- | --- | --- | --- |
| first | `src/git/git.ts` | `src/git/git.ts` | 113 |
| first | `src/git/git.ts` | `src/git/worktrees/worktrees.ts` | 106 |
| first | `src/worktree/work-to-lose.ts` | `src/worktree/work-to-lose.ts` | 94 |
| first | `src/worktree/work-to-lose.ts` | `src/worktree/own-commits/same-file.ts` | 63 |
| first | `src/worktree/work-to-lose.ts` | `src/worktree/own-commits/own-commits.ts` | 44 |
| second | `src/commands/create/place/place.ts` | `src/commands/create/place/place.ts` | 119 |
| second | `src/commands/create/place/place.ts` | `src/commands/create/place/add/add.ts` | 180 |
| second | `src/core/repo-ref/repo-ref.ts` | `src/core/repo-ref/repo-ref.ts` | 56 |
| second | `src/core/repo-ref/repo-ref.ts` | `src/core/repo-ref/name-with-owner/name-with-owner.ts` | 11 |
| second | `src/git/submodules/submodules.ts` | `src/git/submodules/submodules.ts` | 77 |
| second | `src/git/submodules/submodules.ts` | `src/git/submodules/gitlinks/gitlinks.ts` | 40 |

The parts hold these declarations:

- `src/git/worktrees/worktrees.ts`: `Worktree`, `worktrees`, `dirtyFiles`, `ChangedCount`, `changedFileCount` and `ignoredEntries`.
- `src/worktree/own-commits/same-file.ts`: `sameFile` and `filesAt`.
- `src/worktree/own-commits/own-commits.ts`: `uninitializedFiles`, `retainedCommits`, `OwnCommits` and `ownCommitsIn`.
- `src/commands/create/place/add/add.ts`: the declarations from `pullRequestTarget` to `reuseOmpPrCheckout`. `place.ts` keeps `switchArgs`, `placeCheckout`, `placeNew` and `placeWorktree`.
- `src/core/repo-ref/name-with-owner/name-with-owner.ts`: `NAME_WITH_OWNER`. The function `nameWithOwner` stays in `repo-ref.ts`, because its type `GithubRepoRef` is there, and a move makes an import cycle.
- `src/git/submodules/gitlinks/gitlinks.ts`: `gitlinks` and `recordedSubmoduleCommit`.

A white-box test moved with its subject when it calls a moved function directly.

### To balance the shards again

1. For each shard, get the mean of its job seconds over all runs with the same globs, at least 3. Read them with `gh run view <run> --json jobs`.
2. Select a move from the shard with the largest mean to the shard with the smallest mean.
3. Select it only when the larger mean is more than about 15% above the smaller.
4. Keep apart the directories that the Decision names.
5. Put the candidate matrix on 3 branches `ci-probe/<name>-run1` to `ci-probe/<name>-run3`. When the move needs a new subdirectory, each branch also holds the `git mv`.
6. Start one run on each branch with `gh workflow run ci.yml --ref <branch>`.
7. Compare the changed shards by their means. Keep the move only when the largest mean gets smaller.
8. When a mutant ends as `Timeout`, limit its loop by data so that a test fails. Do not lower `timeoutMS`.
9. Delete the branches with `git push origin --delete <branch>`.

## Reopen when

With all runs of the same globs, the largest mean of a shard is more than 1.5 times the smallest, and each of the 2 shards has more than 3 runs. Or a mutant ends as a `RuntimeError` or a `Timeout`, or one file alone needs more time than the largest shard.
