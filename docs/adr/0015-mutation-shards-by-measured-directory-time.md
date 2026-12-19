# ADR-0015: Mutation shards name directories, balanced by measured time

Status: Accepted

## Decision

The `mutation` job of `.github/workflows/ci.yml` runs 15 shard jobs. Each shard names directories of `src/` only, in one of 2 glob forms: `src/<dir>/*.ts` or `src/<dir>/**/*.ts`. A shard names no single file, no line range and no negation. The CI step adds `!src/**/test/**` to the globs of each shard, so no shard mutates a test.

The shards are balanced by the Stryker time of each file, measured on CI, not by the count of mutants. When the files of one directory must go into different shards, some of its files move into a new subdirectory. A file that alone is over the cap of a shard is split into 2 or 3 files. A moved or split declaration keeps its text: only its import and export lines change. These directories are there because of a shard:

- `src/git/commits/` holds `history.ts` of `src/git/`.
- `src/git/layout/` holds `layout.ts` of `src/git/`.
- `src/git/submodules/` holds `submodules.ts` of `src/git/commits/`.
- `src/git/worktrees/` holds the worktree reads of `src/git/git.ts`.
- `src/core/proc/` holds `proc.ts` of `src/core/`.
- `src/core/repo-ref/` holds `repo-ref.ts` of `src/core/`.
- `src/commands/create/place/` holds `place.ts` of `src/commands/create/`.
- `src/worktree/own-commits/` holds the file compare and the commit reads of `src/worktree/work-to-lose.ts`.

The mutation run has only the `whitebox` Vitest project. `vitest.config.ts` drops the `blackbox` and `repo` projects when `STRYKER_MUTATOR_WORKER` is set, and the shard jobs install no Luau tool. A white-box test can use a fake timer. A black-box test uses no fake timer: it awaits the operation or a signal of a real process.

The shard jobs and the job `Mutation testing` run for a push to `develop`, and for a manual run (`workflow_dispatch`) of a branch other than `wiki-sync`, `release/**` and `hotfix/**`. They do not run for a pull request, for `release/**`, for `hotfix/**` or for a push to `main`. The job `Mutation testing` needs the 15 shard jobs, runs also when a shard fails, and is green only when each shard is green. It merges the 15 reports into one summary.

The gate job runs on each run of `ci.yml`, because GitHub counts a skipped job as green for a check that a ruleset needs. It waits for `ci` and `Mutation testing` and gives the result for the branch. A push run and a manual run give it the name `Release gate`, and a pull request run gives it the name `Pull request gate`. Thus a commit that only a pull request into `develop` tested has no `Release gate` check.

On `release/**` the gate runs no test. `scripts/release-paths.sh` fails when the branch changed a file other than a `*.md` file and `plugin.toml` after it left `develop`. Thus a fix on a release branch goes into `develop` first. Then `scripts/release-gate.sh` waits for the run of `ci.yml` on `develop` of the commit where the branch left `develop`. When it finds no run, it looks again at an interval of 10 s, at most 12 times. It passes only when the newest `Mutation testing` check run of that commit that did not skip is green. On `hotfix/**` the job `ci` runs, and the gate follows it. On `develop` and each other branch it follows `Mutation testing` of the same run, and for a pull request into `develop` it follows `ci`. On `wiki-sync` it passes only when the branch changed only `docs/` after it left `main`. A pull request into `main` needs the check `Release gate`, so a release starts only from a `develop` commit with a green mutation run. The limit: a manual run of a feature branch gives `Release gate` from its own mutation run.

`test/ci/mutation-shards.test.ts` fails when a shard names a glob of a different form, when a source file is in no shard or in 2 shards, or when the shard numbers of the matrix are not the same as those of its `include` entries. `test/ci/release-gate.test.ts` fails when a job runs for a different event or branch, when the gate job can skip, when it has a different name for an event, or when its step gives a different result for a branch. `test/ci/release-paths.test.ts` fails when `scripts/release-paths.sh` permits a different path for a release branch or for `wiki-sync`.

## Why

The single job ran for 66 min, and it was the critical path of a release: a pull request into `main` waited for a green `Mutation testing` check.

A count of mutants does not predict the time of a shard. The time of a mutant depends on the tests that cover it, and these tests are different in each directory. For example, `src/core/proc/proc.ts` has 36 mutants and needs 130 s of mutant time, and `src/config/config.ts` has 233 mutants and needs 24 s. Thus the shards use measured times.

### The measured times

A probe branch `ci-probe/shard-times` replaced the matrix of the `mutation` job with one job for each source file. Each job mutated only its file. The probe ran 2 times on CI, in the runs `50496238720` and `50496930873`. The Stryker log of each job has 2 lines with a time:

- `Initial test run succeeded. Ran <t> tests in <duration>` gives the dry run.
- `Done in <duration>` gives the full time. The mutant time is the full time less the dry run.

Each value below is the mean of the runs with a result for the file. The Runs column gives the count of these runs. The table names a file that moved after the probe by its new path. `src/git/git.ts` and `src/worktree/work-to-lose.ts` are the files before the split.

| File | Mutants | Dry run (s) | Mutant time (s) | Runs |
| --- | --- | --- | --- | --- |
| `src/worktree/work-to-lose.ts` | 201 | 76 | 158 | 1 |
| `src/git/git.ts` | 219 | 82 | 145 | 1 |
| `src/git/layout/layout.ts` | 84 | 58 | 130 | 2 |
| `src/core/proc/proc.ts` | 36 | 62 | 130 | 2 |
| `src/commands/create/place/place.ts` | 299 | 43 | 120 | 2 |
| `src/git/submodules/submodules.ts` | 117 | 74 | 112 | 2 |
| `src/core/repo-ref/repo-ref.ts` | 67 | 71 | 91 | 2 |
| `src/ovnfs/checkout-place.ts` | 211 | 52 | 76 | 2 |
| `src/github/issue.ts` | 278 | 46 | 72 | 2 |
| `src/commands/remove/remove.ts` | 158 | 40 | 70 | 2 |
| `src/commands/create/create.ts` | 97 | 48 | 69 | 2 |
| `src/config/paths.ts` | 232 | 53 | 69 | 2 |
| `src/tern/tern.ts` | 135 | 60 | 53 | 2 |
| `src/omp/omp.ts` | 96 | 42 | 46 | 2 |
| `src/git/commits/history.ts` | 69 | 71 | 43 | 2 |
| `src/commands/remove/tabs.ts` | 126 | 30 | 41 | 2 |
| `src/ovnfs/ovnfs.ts` | 152 | 62 | 39 | 2 |
| `src/commands/setup/setup.ts` | 144 | 26 | 36 | 2 |
| `src/github/github.ts` | 116 | 57 | 34 | 2 |
| `src/commands/list/list.ts` | 127 | 39 | 33 | 1 |
| `src/core/json.ts` | 22 | 72 | 33 | 2 |
| `src/commands/branches/branches.ts` | 118 | 43 | 32 | 2 |
| `src/cli/cli.ts` | 94 | 40 | 26 | 2 |
| `src/commands/remove/branch.ts` | 97 | 34 | 26 | 2 |
| `src/config/config.ts` | 233 | 50 | 24 | 2 |
| `src/core/inspection-pool.ts` | 11 | 58 | 24 | 2 |
| `src/worktree/relocate.ts` | 81 | 48 | 24 | 2 |
| `src/commands/create/tab.ts` | 57 | 33 | 23 | 1 |
| `src/git/folder-files.ts` | 38 | 69 | 20 | 2 |
| `src/commands/repos/repos.ts` | 58 | 42 | 9 | 2 |
| `src/commands/issue-ref/issue-ref.ts` | 25 | 44 | 5 | 2 |
| `src/cli/usage.ts` | 17 | 38 | 4 | 2 |
| `src/commands/new-repo/new-repo.ts` | 24 | 27 | 4 | 2 |
| `src/commands/resolve/resolve.ts` | 19 | 40 | 4 | 2 |
| `src/commands/remove/context.ts` | 8 | 44 | 2 | 2 |
| `src/commands/clone/clone.ts` | 4 | 35 | 2 | 1 |
| `src/commands/config/config.ts` | 2 | 39 | 2 | 2 |
| `src/commands/create/types.ts` | 0 | 34 | 2 | 2 |

The files hold 3872 mutants together, the total of a full run. The sum of the mutant times is `M` = 1832 s. The largest dry run is `D` = 82 s, of `src/git/git.ts`.

### The fixed cost of a shard

Each shard job pays a fixed cost before its first mutant. The setup steps of the job need about 15 s on CI. Stryker then does a dry run of the white-box tests that are related to the mutated files, which ran for 26 s to 82 s on CI. More shards cut the mutant time of each shard, but each shard pays the fixed cost again. The gate job `Mutation testing` adds the same time to each shard count, so the model does not include it.

### Why `src/core/` has 3 directories

`src/core/` alone set the wall clock of the workflow: 878 s and 1083 s. Two of its files are slow for their count of mutants:

- Most white-box tests run a process through `proc.ts`, so Stryker runs hundreds of tests for each mutant of `proc.ts`.
- The 2 regular expressions of `repo-ref.ts` are constants at the top of the module. Stryker cannot tell which test covers a mutant of such a constant (a static mutant), so it runs all related tests for each of its 20 static mutants.

A move of `proc.ts` alone kept 911 s in `src/core/`, 7% less, which is below the threshold of 10% for a split. A second move of `repo-ref.ts` keeps only 293 s in `src/core/`, and no core directory then sets the wall clock.

### The shard count

The time of a shard is the largest dry run of its files plus the sum of their mutant times. With `n` shards, the ideal wall clock is `ideal(n) = D + M / n`. The first rule gave the smallest `n` from 10 to 20 with `ideal(n)` at most 1.10 times `ideal(20)`. That gives 17 shards, with `ideal(17)` = 190 s and a cap of `D + 1.15 × M / 17` = 206 s for a shard.

The workflow uses 15 shards and not 17. With 15 shards and 2 split files, the largest modeled shard is 195 s. More shards cannot go below about 190 s, because 3 files fill a shard alone:

- `src/core/proc/proc.ts` needs 192 s.
- `src/git/layout/layout.ts` needs 189 s.
- `src/git/submodules/submodules.ts` needs 186 s.

Thus 17 shards cost 2 more jobs for no shorter wall clock. A file is split only when it alone is over the cap. Two files were over it: `src/git/git.ts` alone ran for 227 s, and `src/worktree/work-to-lose.ts` alone ran for 234 s.

### The split files

Each part keeps the declarations of the file before the split. Stryker counted the mutants of each part with no test run. The mutant time of each part is not measured: the model splits the time of the file between its parts.

| File before the split | Part | Mutants |
| --- | --- | --- |
| `src/git/git.ts` | `src/git/git.ts` | 113 |
| `src/git/git.ts` | `src/git/worktrees/worktrees.ts` | 106 |
| `src/worktree/work-to-lose.ts` | `src/worktree/work-to-lose.ts` | 94 |
| `src/worktree/work-to-lose.ts` | `src/worktree/own-commits/same-file.ts` | 63 |
| `src/worktree/work-to-lose.ts` | `src/worktree/own-commits/own-commits.ts` | 44 |

`src/git/worktrees/worktrees.ts` holds `Worktree`, `worktrees`, `dirtyFiles`, `ChangedCount`, `changedFileCount` and `ignoredEntries`. `src/worktree/own-commits/same-file.ts` holds `sameFile` and `filesAt`. `src/worktree/own-commits/own-commits.ts` holds `uninitializedFiles`, `retainedCommits`, `OwnCommits` and `ownCommitsIn`. Their white-box tests moved with them when a test calls a moved function.

These files moved whole:

- `layout.ts` went from `src/git/` to `src/git/layout/`.
- `submodules.ts` went from `src/git/commits/` to `src/git/submodules/`.
- `place.ts` went from `src/commands/create/` to `src/commands/create/place/`.

### The shards

The packing puts the largest unit first, into the shard with the most time of its directory when it fits, else into the shard with the smallest sum. Shard 1 is the largest by modeled time.

| Shard | Directories | Mutants | Modeled seconds |
| --- | --- | --- | --- |
| 1 | `src/core/repo-ref/`, `src/commands/list/` | 194 | 195 |
| 2 | `src/github/`, `src/commands/branches/` | 512 | 195 |
| 3 | `src/core/proc/` | 36 | 192 |
| 4 | `src/worktree/own-commits/`, `src/tern/` | 242 | 190 |
| 5 | `src/git/layout/` | 84 | 189 |
| 6 | `src/commands/create/*.ts`, `src/omp/` | 250 | 188 |
| 7 | `src/git/submodules/` | 117 | 186 |
| 8 | `src/worktree/*.ts` | 175 | 186 |
| 9 | `src/git/*.ts` | 151 | 186 |
| 10 | `src/ovnfs/`, `src/commands/repos/` | 421 | 186 |
| 11 | `src/config/`, `src/commands/setup/` | 609 | 181 |
| 12 | `src/commands/create/place/`, `clone`, `config`, `issue-ref`, `new-repo` and `resolve` of `src/commands/` | 373 | 181 |
| 13 | `src/commands/remove/` | 389 | 179 |
| 14 | `src/git/worktrees/`, `src/cli/` | 217 | 174 |
| 15 | `src/core/*.ts`, `src/git/commits/` | 102 | 171 |

The shards hold 3872 mutants together. The CI job seconds of the first run of this layout go into this table after that run.

GitHub Actions runs at most 20 jobs at the same time for a free user account, and a matrix has at most 256 jobs. The 15 shard jobs run at the same time. `Mutation testing` starts after them, and `Release gate` after that. No other job of the workflow runs for a push to `develop`.

### History

The layout before had 10 shards, balanced by local measured times of each directory. In its 2 runs on `develop`, a shard job ran for 176 to 392 s and for 154 to 404 s. The first of these runs ran for 441 s with `Mutation testing` and `Release gate`.

In a run of `src/core/proc/` alone, the `StringLiteral` mutant on line 92 of `proc.ts` crashes the test runner, and Stryker reports it as a runtime error. A runtime error does not count in the score, so the score stays 100, and the mutant stays in the total.

## Reopen when

The largest shard job runs for 2 times the time of the smallest in 3 CI runs in sequence, or one file alone needs more time than the cap of a shard.
