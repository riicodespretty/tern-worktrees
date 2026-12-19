# ADR-0015: Mutation shards name directories, balanced by measured time

Status: Accepted

## Decision

The `mutation` job of `.github/workflows/ci.yml` runs 8 shard jobs. Each shard names directories of `src/` only, in one of 2 glob forms: `src/<dir>/*.ts` or `src/<dir>/**/*.ts`. A shard names no single file, no line range and no negation. The CI step adds `!src/**/test/**` to the globs of each shard, so no shard mutates a test.

The shards are balanced by the measured local Stryker time of each directory, not by the count of mutants. When one directory alone is too large for a shard, some of its files move into a new subdirectory, and the 2 directories go into different shards. The moved files keep their content: only their import specifiers change. Thus `src/git/commits/` holds `history.ts` and `submodules.ts` of `src/git/`.

The mutation run has only the `whitebox` Vitest project. `vitest.config.ts` drops the `blackbox` and `repo` projects when `STRYKER_MUTATOR_WORKER` is set, and the shard jobs install no Luau tool. A white-box test can use a fake timer. A black-box test uses no fake timer: it awaits the operation or a signal of a real process.

The shard jobs and the job `Mutation testing` run for a push to `develop`, and for a manual run (`workflow_dispatch`) of a branch other than `wiki-sync`. They do not run for a pull request, for `release/**`, for `hotfix/**` or for `main`. The job `Mutation testing` needs the 8 shard jobs, runs also when a shard fails, and is green only when each shard is green. It merges the 8 reports into one summary.

A push to `release/**` or `hotfix/**` runs the job `Release gate` and no test. `scripts/release-gate.sh` passes only when the newest `Mutation testing` check run of the commit where the branch left `develop` is green, and waits for that run when it is still in progress. A pull request into `main` needs the check `Release gate`, so a release starts only from a `develop` commit with a green mutation run.

`test/ci/mutation-shards.test.ts` fails when a shard names a glob of a different form, when a source file is in no shard or in 2 shards, or when the shard numbers of the matrix are not the same as those of its `include` entries.

## Why

The single job ran for 66 min, and it was the critical path of a release: a pull request into `main` waited for a green `Mutation testing` check.

A count of mutants does not predict the time of a shard. The time of a mutant depends on the tests that cover it, and these tests are different in each directory. For example, `src/core/` has 136 mutants and needs 1406 s, and `src/commands/` with its 9 small commands has 521 mutants and needs 503 s. Thus the shards use measured times.

Each time below is the wall time of one local run on a directory alone, with the 1-minute load average of the machine at the start. Each run held a lock, so no other Stryker run or full test run of this machine ran at the same time:

```sh
vp run test.mutation -- --force --concurrency 3 --mutate 'src/<dir>/**/*.ts,!src/**/test/**'
```

| Directory | Mutants | Dry run (s) | Wall time (s) | Load |
| --- | --- | --- | --- | --- |
| `src/git/` before the split | 527 | 269 | 1856 | 4.9 |
| `src/git/*.ts` | 341 | 277 | 1750 | 8.8 |
| `src/git/commits/` | 186 | measured in T18 | measured in T18 |  |
| `src/core/` | 136 | 263 | 1406 | 5.2 |
| `src/commands/create/` | 453 | 184 | 1064 | 6.2 |
| `src/worktree/` | 282 | 237 | 1019 | 6.6 |
| `src/config/` | 465 | 210 | 844 | 6.2 |
| `src/ovnfs/` | 363 | 207 | 728 | 5.5 |
| `src/commands/remove/` | 389 | 134 | 665 | 6.6 |
| `src/commands/` `branches`, `clone`, `config`, `issue-ref`, `list`, `new-repo`, `repos`, `resolve`, `setup` | 521 | 138 | 503 | 5.8 |
| `src/github/` | 394 | 195 | 484 | 5.3 |
| `src/omp/` | 96 | 215 | 448 | 5.5 |
| `src/tern/` | 135 | 194 | 368 | 4.4 |
| `src/cli/` | 111 | 132 | 200 | 5.5 |

A first run of `src/git/` gave 1921 s at a load of 14.5. The table keeps the lower of the 2 runs.

| Shard | Directories | Mutants | Local seconds |
| --- | --- | --- | --- |
| 1 | `src/git/*.ts` | 341 | 1750 |
| 2 | `src/core/` | 136 | 1406 |
| 3 | `src/commands/create/` | 453 | 1064 |
| 4 | `src/worktree/`, `src/cli/` | 393 | 1219 |
| 5 | `src/config/`, `src/tern/` | 600 | 1212 |
| 6 | `src/ovnfs/`, `src/github/` | 757 | 1212 |
| 7 | `src/commands/remove/`, `src/omp/` | 485 | 1113 |
| 8 | the 9 small commands, `src/git/commits/` | 707 | 503, and `src/git/commits/` measured in T18 |
| CI | the 8 shard jobs | 3872 | measured after the first CI run |

The local seconds of a shard are the sum of the wall times of its directories. The split of `src/git/` did not balance the shards: `src/git/*.ts` alone needs 1750 s, more than 1.25 times the mean of the measured shards. This layout of 8 shards is an interim layout, and T18 replaces it. After the white-box suite gets faster, T18 measures each directory again, with the fixed cost of a shard job, and picks the shard count with the fastest wall clock that GitHub Actions supports. T18 also does the sum check of the moved files: the mutant totals of the shards equal the total of a full local run, with a score of 100.

## Reopen when

The largest shard job runs for 2 times the time of the smallest in 3 CI runs in sequence, or a different shard count gives a faster wall clock.
