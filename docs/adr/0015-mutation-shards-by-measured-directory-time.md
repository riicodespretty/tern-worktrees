# ADR-0015: Mutation shards name directories, balanced by measured time

Status: Accepted

## Decision

The `mutation` job of `.github/workflows/ci.yml` runs 10 shard jobs. Each shard names directories of `src/` only, in one of 2 glob forms: `src/<dir>/*.ts` or `src/<dir>/**/*.ts`. A shard names no single file, no line range and no negation. The CI step adds `!src/**/test/**` to the globs of each shard, so no shard mutates a test.

The shards are balanced by the measured local Stryker time of each directory, not by the count of mutants. When one directory alone is too large for a shard, some of its files move into a new subdirectory, and the 2 directories go into different shards. The moved files keep their content: only their import specifiers change. Thus `src/git/commits/` holds `history.ts` and `submodules.ts` of `src/git/`, `src/core/proc/` holds `proc.ts` of `src/core/`, and `src/core/repo-ref/` holds `repo-ref.ts` of `src/core/`.

The mutation run has only the `whitebox` Vitest project. `vitest.config.ts` drops the `blackbox` and `repo` projects when `STRYKER_MUTATOR_WORKER` is set, and the shard jobs install no Luau tool. A white-box test can use a fake timer. A black-box test uses no fake timer: it awaits the operation or a signal of a real process.

The shard jobs and the job `Mutation testing` run for a push to `develop`, and for a manual run (`workflow_dispatch`) of a branch other than `wiki-sync`, `release/**` and `hotfix/**`. They do not run for a pull request, for `release/**`, for `hotfix/**` or for a push to `main`. The job `Mutation testing` needs the 10 shard jobs, runs also when a shard fails, and is green only when each shard is green. It merges the 10 reports into one summary.

The gate job runs on each run of `ci.yml`, because GitHub counts a skipped job as green for a check that a ruleset needs. It waits for `ci` and `Mutation testing` and gives the result for the branch. A push run and a manual run give it the name `Release gate`, and a pull request run gives it the name `Pull request gate`. Thus a commit that only a pull request into `develop` tested has no `Release gate` check.

On `release/**` the gate runs no test. `scripts/release-paths.sh` fails when the branch changed a file other than a `*.md` file and `plugin.toml` after it left `develop`. Thus a fix on a release branch goes into `develop` first. Then `scripts/release-gate.sh` waits for the run of `ci.yml` on `develop` of the commit where the branch left `develop`. When it finds no run, it looks again at an interval of 10 s, at most 12 times. It passes only when the newest `Mutation testing` check run of that commit that did not skip is green. On `hotfix/**` the job `ci` runs, and the gate follows it. On `develop` and each other branch it follows `Mutation testing` of the same run, and for a pull request into `develop` it follows `ci`. On `wiki-sync` it passes only when the branch changed only `docs/` after it left `main`. A pull request into `main` needs the check `Release gate`, so a release starts only from a `develop` commit with a green mutation run. The limit: a manual run of a feature branch gives `Release gate` from its own mutation run.

`test/ci/mutation-shards.test.ts` fails when a shard names a glob of a different form, when a source file is in no shard or in 2 shards, or when the shard numbers of the matrix are not the same as those of its `include` entries. `test/ci/release-gate.test.ts` fails when a job runs for a different event or branch, when the gate job can skip, when it has a different name for an event, or when its step gives a different result for a branch. `test/ci/release-paths.test.ts` fails when `scripts/release-paths.sh` permits a different path for a release branch or for `wiki-sync`.

## Why

The single job ran for 66 min, and it was the critical path of a release: a pull request into `main` waited for a green `Mutation testing` check.

A count of mutants does not predict the time of a shard. The time of a mutant depends on the tests that cover it, and these tests are different in each directory. For example, `src/core/proc/` has 36 mutants and needs 581 s, and the 9 small commands of `src/commands/` have 521 mutants and need 410 s. Thus the shards use measured times.

### The measured times

Each row below comes from one local run on a directory alone, after the white-box suite got shared git fixtures. Each run held a lock, so no other Stryker run or test run of this machine ran at the same time:

```sh
vp run test.mutation -- --force --concurrency 3 --dryRunTimeoutMinutes 60 --mutate 'src/<dir>/**/*.ts,!src/**/test/**'
```

The dry run column is the time from the start until the end of the dry run. The mutant column is the remaining wall time. The load is the 1-minute load average of the machine at the start. Where a directory has 2 runs, the row shows the two times, and the model uses their mean. Two runs of one directory can be different by as much as 25%, so the model compares directories and not seconds.

| Directory | Mutants | Dry run (s) | Mutants (s) | Wall time (s) | Load |
| --- | --- | --- | --- | --- | --- |
| `src/core/` before the split | 136 | 123 and 193 | 755 and 890 | 878 and 1083 | 4.7 and 8.8 |
| `src/commands/create/` | 453 | 92 and 119 | 592 and 740 | 684 and 859 | 4.8 and 4.1 |
| `src/core/repo-ref/` | 67 | 156 | 490 | 646 | 5.6 |
| `src/git/*.ts` | 341 | 134 | 508 | 642 | 9.4 |
| `src/worktree/` | 282 | 122 | 504 | 626 | 9.7 |
| `src/ovnfs/` | 363 | 144 | 448 | 592 | 9.7 |
| `src/core/proc/` | 36 | 176 and 183 | 394 and 409 | 570 and 592 | 4.5 and 5.5 |
| `src/git/commits/` | 186 | 119 | 437 | 556 | 7.0 |
| `src/config/` | 465 | 145 | 408 | 553 | 17.1 |
| `src/commands/remove/` | 389 | 101 | 421 | 522 | 9.2 |
| `src/github/` | 394 | 152 | 269 | 421 | 10.1 |
| the 9 small commands of `src/commands/` | 521 | 93 | 317 | 410 | 17.2 |
| `src/omp/` | 96 | 167 | 159 | 326 | 18.0 |
| `src/core/*.ts` | 33 | 141 | 152 | 293 | 8.5 |
| `src/tern/` | 135 | 162 | 128 | 290 | 8.0 |
| `src/cli/` | 111 | 100 | 70 | 170 | 9.0 |

The 9 small commands are `branches`, `clone`, `config`, `issue-ref`, `list`, `new-repo`, `repos`, `resolve` and `setup`. Each run has a score of 100. The directories after the split hold 3872 mutants together, the same total as a full run before the split.

### The fixed cost of a shard

Each shard job pays a fixed cost before its first mutant. The setup step of the job needs about 10 s on CI. Stryker then does a dry run of the white-box tests that are related to the mutated files, which ran for 92 s to 183 s locally. The dry run of the last single CI job ran for 113 s with 1098 tests. More shards cut the mutant time of each shard, but each shard pays the fixed cost again. The gate job `Mutation testing` adds the same time to each shard count, so the model does not include it.

### Why `src/core/` has 3 directories

`src/core/` alone set the wall clock of the workflow: 878 s and 1083 s. Two of its files are slow for their count of mutants:

- Most white-box tests run a process through `proc.ts`, so Stryker runs hundreds of tests for each mutant of `proc.ts`.
- The 2 regular expressions of `repo-ref.ts` are constants at the top of the module. Stryker cannot tell which test covers a mutant of such a constant (a static mutant), so it runs all related tests for each of its 20 static mutants.

A move of `proc.ts` alone kept 911 s in `src/core/`, 7% less, which is below the threshold of 10% for a split. A second move of `repo-ref.ts` keeps only 293 s in `src/core/`, and no core directory then sets the wall clock.

### The shard count

For each shard count from 8 to 20, the model finds the packing of whole directories with the smallest largest shard. The time of a shard is the largest dry run of its directories plus the sum of their mutant times.

| Shards | Without the split of `src/core/` (s) | With `proc.ts` moved (s) | With `proc.ts` and `repo-ref.ts` moved (s) |
| --- | --- | --- | --- |
| 8 | 980 | 989 | 989 |
| 9 | 980 | 911 | 898 |
| 10 | 980 | 911 | 772 |
| 11 to 20 | 980 | 911 | 772 |

The workflow uses 10 shards with the two moves. From 10 shards on, the model gives 772 s: the time of `src/commands/create/` alone, the largest directory. More shards cannot go below it, so 10 is the smallest count with the lowest wall clock. The 2 moves cut the modeled wall clock by 21%.

GitHub Actions runs at most 20 jobs at the same time for a free user account, and a matrix has at most 256 jobs. The 10 shard jobs run at the same time. `Mutation testing` starts after them, and `Release gate` after that. No other job of the workflow runs for a push to `develop`.

| Shard | Directories | Mutants | Modeled local seconds | CI job seconds |
| --- | --- | --- | --- | --- |
| 1 | `src/commands/create/` | 453 | 772 | 379 |
| 2 | `src/git/*.ts` | 341 | 642 | 366 |
| 3 | `src/worktree/` | 282 | 626 | 179 |
| 4 | `src/core/repo-ref/` | 67 | 646 | 176 |
| 5 | `src/ovnfs/` | 363 | 592 | 200 |
| 6 | `src/git/commits/`, `src/cli/` | 297 | 626 | 344 |
| 7 | `src/commands/remove/`, `src/tern/` | 524 | 711 | 194 |
| 8 | `src/config/`, `src/core/*.ts` | 498 | 705 | 392 |
| 9 | `src/core/proc/`, `src/omp/` | 132 | 740 | 195 |
| 10 | the 9 small commands, `src/github/` | 915 | 738 | 354 |

A CI runner of a public repository has 4 processors, and Stryker starts 4 workers there, where the local runs used 3. Thus the model picks the count from the ratio of the times, and not from the seconds.

The CI job seconds are from the first run on `develop`, for commit `d098fe8` on 2026-12-19. The 10 shard jobs held 3872 mutants and each was green. The last shard job completed 399 s after the start of the run, and the run with `Mutation testing` and `Release gate` ran for 441 s. The single job before ran for 66 min. In that run the largest shard job (392 s) ran for 2.2 times the time of the smallest (176 s), which is 1 of the 3 runs of the condition below.

In a run of `src/core/proc/` alone, the `StringLiteral` mutant on line 92 of `proc.ts` crashes the test runner, and Stryker reports it as a runtime error. A runtime error does not count in the score, so the score stays 100, and the mutant stays in the total.

## Reopen when

The largest shard job runs for 2 times the time of the smallest in 3 CI runs in sequence, or a measured directory alone needs more time than `src/commands/create/`.
