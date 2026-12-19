# ADR-0015: Mutation shards name directories, balanced by measured time

Status: Accepted

## Decision

The `mutation` job of `.github/workflows/ci.yml` runs 15 shard jobs. Each shard names directories of `src/` only, in one of 2 glob forms: `src/<dir>/*.ts` or `src/<dir>/**/*.ts`. A shard names no single file, no line range and no negation. The CI step adds `!src/**/test/**` to the globs of each shard, so no shard mutates a test.

The shards are balanced by the mutant time of each file in the Stryker report of a shard run on CI, not by the count of mutants. When the files of one directory must go into different shards, some of its files move into a new subdirectory. A file that alone is over the cap of a shard is split into 2 or 3 files. A moved or split declaration keeps its text. A split changes only import and export lines, and adds the doc comment that the lint rule needs on a new export. These directories are there because of a shard:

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

The mutation run has only the `whitebox` Vitest project. `vitest.config.ts` drops the `blackbox` and `repo` projects when `STRYKER_MUTATOR_WORKER` is set, and the shard jobs install no Luau tool. A white-box test can use a fake timer. A black-box test uses no fake timer: it awaits the operation or a signal of a real process.

The shard jobs and the job `Mutation testing` run for a push to `develop`, and for a manual run (`workflow_dispatch`) of a branch other than `wiki-sync`, `release/**` and `hotfix/**`. They do not run for a pull request, for `release/**`, for `hotfix/**` or for a push to `main`. The job `Mutation testing` needs the 15 shard jobs, runs also when a shard fails, and is green only when each shard is green. It merges the 15 reports into one summary.

The gate job runs on each run of `ci.yml`, because GitHub counts a skipped job as green for a check that a ruleset needs. It waits for `ci` and `Mutation testing` and gives the result for the branch. A push run and a manual run give it the name `Release gate`, and a pull request run gives it the name `Pull request gate`. Thus a commit that only a pull request into `develop` tested has no `Release gate` check.

On `release/**` the gate runs no test. `scripts/release-paths.sh` fails when the branch changed a file other than a `*.md` file and `plugin.toml` after it left `develop`. A rename counts with the path before and the path after it. Thus a fix on a release branch goes into `develop` first. Then `scripts/release-gate.sh` waits for the run of `ci.yml` on `develop` of the commit where the branch left `develop`. When it finds no run, it looks again at an interval of 10 s, at most 12 times. It passes only when the newest `Mutation testing` check run of that commit that did not skip is green. On `hotfix/**` the job `ci` runs, and the gate follows it. On `develop` and each other branch it follows `Mutation testing` of the same run, and for a pull request into `develop` it follows `ci`. On `wiki-sync` it passes only when the branch changed only `docs/` after it left `main`. A pull request into `main` needs the check `Release gate`, so a release starts only from a `develop` commit with a green mutation run. The limit: a manual run of a feature branch gives `Release gate` from its own mutation run.

`test/ci/mutation-shards.test.ts` fails when a shard names a glob of a different form, when a source file is in no shard or in 2 shards, or when the shard numbers of the matrix are not the same as those of its `include` entries. `test/ci/release-gate.test.ts` fails when a job runs for a different event or branch, when the gate job can skip, when it has a different name for an event, or when its step gives a different result for a branch. `test/ci/release-paths.test.ts` fails when `scripts/release-paths.sh` permits a different path for a release branch or for `wiki-sync`, also after a rename.

## Why

The single job ran for 66 min, and it was the critical path of a release: a pull request into `main` waited for a green `Mutation testing` check.

A count of mutants does not predict the time of a shard. The time of a mutant depends on the tests that cover it, and these tests are different in each directory. For example, `src/core/proc/proc.ts` has 36 mutants and sets the longest shard, and `src/config/paths/paths.ts` has 232 mutants and gets about 36 s of mutant time. Thus the shards use measured times.

### The first try: one CI job for each file

The first 15-shard layout came from a probe that ran one CI job for each source file, 2 times. The probe gave an incorrect time for a file in a shard. For example, `src/config/config.ts` got about 24 s of mutant time alone, and about 157 s in its shard. With that layout, run `50498993347` was green with 3872 mutants, but its shard jobs ran for 167 to 327 s.

### The measured times

The report `mutation.json` of a shard run gives the `duration` of each mutant. Stryker runs 4 workers at the same time on CI, so the mutant time of a shard is the sum of these times divided by 2.2 to 3.1. For most shards it is 2.6. Thus the layout gives each file an estimate: the sum of the mutant times of the file divided by 2.6.

The table that follows is from run `50498993347`. It names `src/config/paths/paths.ts` by its new path. The rows of `src/commands/create/place/place.ts`, `src/core/repo-ref/repo-ref.ts` and `src/git/submodules/submodules.ts` are the files before the second split.

| File | Shard of run 50498993347 | Mutants | Static mutants | Sum of mutant times (s) | Estimated shard seconds (sum / 2.6) |
| --- | --- | --- | --- | --- | --- |
| `src/commands/create/place/place.ts` | 12 | 299 | 4 | 506 | 195 |
| `src/core/repo-ref/repo-ref.ts` | 1 | 67 | 20 | 478 | 184 |
| `src/git/submodules/submodules.ts` | 7 | 117 | 2 | 426 | 164 |
| `src/config/config.ts` | 11 | 233 | 28 | 407 | 157 |
| `src/git/layout/layout.ts` | 5 | 84 | 1 | 365 | 140 |
| `src/worktree/work-to-lose.ts` | 8 | 94 | 19 | 282 | 108 |
| `src/ovnfs/ovnfs.ts` | 10 | 152 | 14 | 247 | 95 |
| `src/git/worktrees/worktrees.ts` | 14 | 106 | 2 | 235 | 90 |
| `src/github/issue.ts` | 2 | 278 | 10 | 211 | 81 |
| `src/omp/omp.ts` | 6 | 96 | 1 | 205 | 79 |
| `src/ovnfs/checkout-place.ts` | 10 | 211 | 9 | 196 | 76 |
| `src/commands/create/create.ts` | 6 | 97 | 1 | 186 | 72 |
| `src/commands/remove/remove.ts` | 13 | 158 | 0 | 179 | 69 |
| `src/commands/remove/tabs.ts` | 13 | 126 | 13 | 176 | 68 |
| `src/tern/tern.ts` | 4 | 135 | 13 | 158 | 61 |
| `src/commands/setup/setup.ts` | 11 | 144 | 3 | 147 | 57 |
| `src/worktree/own-commits/own-commits.ts` | 4 | 44 | 0 | 143 | 55 |
| `src/git/git.ts` | 9 | 113 | 6 | 140 | 54 |
| `src/git/commits/history.ts` | 15 | 69 | 5 | 110 | 42 |
| `src/config/paths/paths.ts` | 11 | 232 | 20 | 93 | 36 |
| `src/commands/remove/branch.ts` | 13 | 97 | 2 | 91 | 35 |
| `src/core/proc/proc.ts` | 3 | 36 | 1 | 82 | 31 |
| `src/github/github.ts` | 2 | 116 | 3 | 69 | 27 |
| `src/commands/create/tab.ts` | 6 | 57 | 0 | 69 | 27 |
| `src/worktree/relocate.ts` | 8 | 81 | 1 | 69 | 26 |
| `src/commands/list/list.ts` | 1 | 127 | 0 | 68 | 26 |
| `src/cli/cli.ts` | 14 | 94 | 9 | 60 | 23 |
| `src/commands/branches/branches.ts` | 2 | 118 | 3 | 57 | 22 |
| `src/core/inspection-pool.ts` | 15 | 11 | 0 | 46 | 18 |
| `src/git/folder-files.ts` | 9 | 38 | 1 | 43 | 16 |
| `src/core/json.ts` | 15 | 22 | 3 | 41 | 16 |
| `src/worktree/own-commits/same-file.ts` | 4 | 63 | 1 | 34 | 13 |
| `src/commands/repos/repos.ts` | 10 | 58 | 0 | 9 | 3 |
| `src/commands/new-repo/new-repo.ts` | 12 | 24 | 0 | 3 | 1 |
| `src/commands/issue-ref/issue-ref.ts` | 12 | 25 | 0 | 3 | 1 |
| `src/commands/resolve/resolve.ts` | 12 | 19 | 0 | 3 | 1 |
| `src/commands/remove/context.ts` | 13 | 8 | 0 | 3 | 1 |
| `src/commands/clone/clone.ts` | 12 | 4 | 0 | 1 | 0 |
| `src/cli/usage.ts` | 14 | 17 | 1 | 1 | 0 |
| `src/commands/config/config.ts` | 12 | 2 | 0 | 0 | 0 |

The table that follows gives each shard of run `50498993347`. The dry run is the Stryker time until its first mutant. The mutant time is the Stryker total less the dry run. The ratio is the sum of mutant times divided by the mutant time.

| Shard | Mutants | Tests in dry run | Dry run (s) | Stryker total (s) | Mutant time (s) | Sum of mutant times (s) | Ratio |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 194 | 787 | 61 | 275 | 214 | 545 | 2.55 |
| 2 | 512 | 606 | 64 | 220 | 156 | 337 | 2.16 |
| 3 | 36 | 1055 | 74 | 238 | 164 | 82 | 0.50 |
| 4 | 242 | 639 | 73 | 200 | 127 | 335 | 2.64 |
| 5 | 84 | 658 | 58 | 176 | 118 | 365 | 3.10 |
| 6 | 250 | 916 | 71 | 232 | 161 | 461 | 2.86 |
| 7 | 117 | 621 | 90 | 252 | 162 | 426 | 2.63 |
| 8 | 175 | 616 | 75 | 204 | 129 | 351 | 2.72 |
| 9 | 151 | 857 | 68 | 149 | 81 | 183 | 2.26 |
| 10 | 421 | 687 | 57 | 227 | 170 | 452 | 2.66 |
| 11 | 609 | 900 | 62 | 313 | 251 | 648 | 2.58 |
| 12 | 373 | 553 | 60 | 260 | 200 | 516 | 2.58 |
| 13 | 389 | 391 | 43 | 218 | 175 | 449 | 2.57 |
| 14 | 217 | 654 | 77 | 200 | 123 | 295 | 2.40 |
| 15 | 102 | 970 | 85 | 161 | 76 | 196 | 2.58 |

The sum of the estimates of all files is `M`, about 2305 s. The dry run of a shard is 43 to 90 s, and the setup steps of a job add about 15 s.

### Static mutants cost the most

Stryker cannot tell which test covers a mutant of a constant at the top of a module (a static mutant). Thus it runs all related tests for each of them. In `src/config/config.ts`, the constants `TEARDOWNS`, `CHECKOUT_MODES` and `DEFAULT_NEW_TAB_HOTKEYS` have 9 mutants and cost about 150 s of 157 s. In `repo-ref.ts`, the regular expression `NAME_WITH_OWNER` costs about 109 s, and `GITHUB_URL` about 45 s. Thus `NAME_WITH_OWNER` has a file of its own, in a different shard from `repo-ref.ts`.

### Why `proc.ts` stays whole

`src/core/proc/proc.ts` is the exception to the ratio: 164 s of mutant time for 82 s of mutant times in the report. One of its mutants crashes the test runner, and the runner starts again. Alone, the file needs about 238 s: 74 s of dry run and 164 s of mutants. A move of `CliError` out of it saves less than 10% and changes the import of about 100 files. Thus `proc.ts` sets the floor of the wall clock, and more shards cannot go below it.

In a run of `src/core/proc/` alone, the `StringLiteral` mutant on line 92 of `proc.ts` crashes the test runner, and Stryker reports it as a runtime error. A runtime error does not count in the score, so the score stays 100, and the mutant stays in the total.

### Why `src/core/` has 3 directories

`src/core/` alone set the wall clock of the 10-shard workflow: 878 s and 1083 s. Two of its files are slow for their count of mutants:

- Most white-box tests run a process through `proc.ts`, so Stryker runs hundreds of tests for each mutant of `proc.ts`.
- The 2 regular expressions of `repo-ref.ts` are constants at the top of the module. Each of its 20 static mutants runs all related tests.

A move of `proc.ts` alone kept 911 s in `src/core/`, 7% less, which is below the threshold of 10% for a split. A second move of `repo-ref.ts` keeps only 293 s in `src/core/`, and no core directory then sets the wall clock.

### The shard count

The cap of a shard is about 240 s of Stryker time, the time of `proc.ts` alone. With 15 shards, the largest shard is at that cap. More shards cost more jobs and cannot go below `proc.ts`. A file is split only when it alone is over the cap of its shard.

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

### The shards

The mutant time of a shard in the table is the sum of the estimates of its files. Shard 1 uses the mutant time of `proc.ts` in run `50498993347`, because the ratio does not apply to it.

| Shard | Directories | Mutants | Estimated mutant time (s) |
| --- | --- | --- | --- |
| 1 | `src/core/proc/` | 36 | 164 |
| 2 | `src/config/*.ts` | 233 | 157 |
| 3 | `src/git/layout/`, `src/cli/` | 195 | 163 |
| 4 | `src/commands/remove/` | 389 | 173 |
| 5 | `src/ovnfs/` | 363 | 171 |
| 6 | `src/commands/create/place/add/`, `src/commands/setup/` | 324 | 157 |
| 7 | `src/commands/create/place/*.ts`, `src/tern/` | 254 | 156 |
| 8 | `src/commands/create/*.ts`, `src/worktree/own-commits/` | 261 | 167 |
| 9 | `src/core/repo-ref/name-with-owner/`, and `list`, `clone`, `config`, `issue-ref`, `new-repo`, `resolve` and `repos` of `src/commands/` | 270 | 144 |
| 10 | `src/core/repo-ref/*.ts`, `src/omp/` | 152 | 153 |
| 11 | `src/git/submodules/gitlinks/`, `src/git/*.ts` | 191 | 158 |
| 12 | `src/git/worktrees/`, `src/git/commits/`, `src/commands/branches/` | 293 | 154 |
| 13 | `src/worktree/*.ts` | 175 | 135 |
| 14 | `src/github/`, `src/config/paths/` | 626 | 144 |
| 15 | `src/git/submodules/*.ts`, `src/core/*.ts` | 110 | 110 |

The shards hold 3872 mutants together, the total of a full run. The CI job seconds of the first run of this layout go into this table after that run.

GitHub Actions runs at most 20 jobs at the same time for a free user account, and a matrix has at most 256 jobs. The 15 shard jobs run at the same time. `Mutation testing` starts after them, and `Release gate` after that. No other job of the workflow runs for a push to `develop`.

### To balance the shards again

Download the `mutation-report-*` artifacts of a run on `develop`. For each file, add the `duration` of its mutants in `mutation.json`, and divide the sum by 2.6. Then pack the files into the shards with these estimates.

### History

- The first layout had 10 shards, balanced by local measured times of each directory. In its 2 runs on `develop`, a shard job ran for 176 to 392 s and for 154 to 404 s. The first of these runs ran for 441 s with `Mutation testing` and `Release gate`.
- The first 15-shard layout used the probe of one CI job for each file. In run `50498993347`, a shard job ran for 167 to 327 s, and the run for 378 s.

## Reopen when

The largest shard job runs for 2 times the time of the smallest in 3 CI runs in sequence, or one file alone needs more time than the cap of a shard.
