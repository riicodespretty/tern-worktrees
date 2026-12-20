# Changelog

The [GitHub releases](https://github.com/riicodespretty/tern-worktrees/releases) hold the notes of each version before 0.4.3.

## Unreleased

### Feature

- Add `tern-wt serve`, which runs the requests of its standard input in one process. The plugin keeps one `serve` process for each window, so a call costs no start of Bun
- Add `tern-wt warm` and the `pool` key of the options file. A new linked worktree moves a ready worktree from `<worktree root>/.pool` and does not copy each file
- Add `remove --dry-run`, which runs each refusal check and changes nothing
- Skip the fetch of `create --branch` when `FETCH_HEAD` of `origin` changed in the last 120 s
- Move a linked worktree to `<worktree root>/.trash` at teardown and delete it in the background
- Close a worktree tab after Tear down passes its checks, and tear the worktree down behind it
- Open a new worktree tab with no second CLI call when each pane folder is in the worktree index

### Fix

- Keep a branch that moved during the teardown of a linked worktree, with `branchKept: "not_deleted"`. Before, `remove` gave `not_merged`

### Docs

- Hold each fact in one file, and replace the ADR files with `docs/decisions.md`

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

