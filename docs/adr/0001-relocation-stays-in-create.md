# ADR-0001: Relocation moves to src/worktree/relocate.ts, and tab opening and setup typing stay in the create command

Status: Accepted. Reopened on map #107, which moved the relocation steps.

## Decision

`src/worktree/relocate.ts` holds the relocation steps behind one function, `relocate(site, target, existing, addAgain)`. `src/commands/create/place/place.ts` checks that the target path is free, calls `relocate`, and passes `addAgain`, which adds the worktree again with plain git. `src/commands/create/tab.ts` keeps the tab opening (`openTab`, `tryOpenTab`) and the setup typing.

## Why

The first decision kept relocation in `create.ts`, because relocation has one caller and a move gave no new test seam (#54, Out of scope, C7 spec H6). Its first reopen condition came true: with the checkout steps of map #107, `create.ts` was at the `max-lines` limit of 500 lines without comments (`oxlint.config.ts`, `eslint/max-lines`). The relocation steps share three things with the other steps of `create`: the main checkout, the path segments that the options file lists as `rebuildable`, and the step that adds the worktree again. They move as one module with these three as its inputs. `relocate` gives its warnings in its result and does not write to the warnings of `create`.

The scout of #54 found no problem in the tab opening and the setup typing (C7 spec H6), so they stay.

## Reopen when

- A second command starts a relocation.
- `create.ts` goes above `max-lines` again.
