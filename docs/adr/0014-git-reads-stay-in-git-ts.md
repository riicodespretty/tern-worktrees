# ADR-0014: The git reads of work to lose stay in src/git/

Status: Accepted

## Decision

`ignoredEntries`, `unpushedCommits` and `submodules` stay in `src/git/`: `ignoredEntries` in `git.ts`, `submodules` in `commits/submodules.ts` and `unpushedCommits` in `commits/history.ts`. The 2 modules are in the subdirectory `src/git/commits/` so that a different mutation shard can hold them ([ADR-0015](0015-mutation-shards-by-measured-directory-time.md)). `src/worktree/work-to-lose.ts` holds the rules of work to lose and calls them. A deepening pass does not move them into `work-to-lose.ts`. The `lines` helper of `git.ts` is an export only for the modules of `src/git/`.

## Why

The move fails the deletion test, and it forces the `lines` helper of `src/git/` out of that folder (#66, Out of scope, C14 spec).

## Reopen when

`work-to-lose.ts` becomes the only caller of each of the three functions, and `lines` has no other caller in `src/git/`.
