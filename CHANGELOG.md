# Changelog

The [GitHub releases](https://github.com/riicodespretty/tern-worktrees/releases) hold the notes of each version before 0.4.3.

## [0.7.1](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.7.1 "2026-12-26")

### Docs

- Rewrite the docs, agent skill and TypeScript comments in plain English, and split long sections
- Correct doc and comment statements that differed from the code, including the teardown toast order and `Force delete`

### Config

- Replace `@vvago/vale` 3.25.1 and its patch with `@vale-cli/vale` 3.33.1, and update `styles/Simplify` to `vale-simplify` 4.0.0
- Enable `--no-skip` in Vale, download the TypeScript grammar in `prepare`, and pin the six Vale packages with sha256 sums
- Fix the CI cache paths to keep `styles/Simplify` out of cache, and include the Vale version in the key
- Block package install scripts with `trustedDependencies` in `package.json`, and remove `@vvago/vale` from Dependabot ignores

## [0.7.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.7.0 "2026-12-26")

### Feature

- Do not count a new dot file or a file in a dot folder at teardown. This applies to linked worktrees, submodules and checkouts, also to a new, unstaged file in a tracked dot folder, for example `.github/workflows/`. Stage or commit such a file to keep it. Tracked changes, ignored hard-to-rebuild files and nested repositories still stop teardown

### Config

- Upgrade `eslint-plugin-jsdoc` to 65.9.0

## [0.6.1](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.6.1 "2026-12-23")

### Config

- Add `.github/dependabot.yml` for weekly updates of the npm packages and GitHub Actions into `develop`, with a 3-day cooldown
- Upgrade the npm packages and `create-pull-request` to the newest compatible versions from at least 3 days before
- Move CI and `@types/node` to Node 26, and move the Vale patch to 3.25.1
- Add `test/ci/toolchain.test.ts` to check that `package.json` holds the versions that `vite-plus` uses
- Keep all `landmines` rules on with no exceptions: replace test mocks and cold starts with seams

### Docs

- Record the Dependabot rules, the `vite-plus` update steps, and the test seams in `CONTRIBUTING.md` and `docs/decisions.md`

## [0.6.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.6.0 "2026-12-21")

### Feature

- Record the default branch in the git setting `branch.<branch>.gh-merge-base` of each new branch that `create` makes. `gh pr create` in the worktree then uses that branch as the base. The default branch is the local `origin/HEAD`. A repository without an `origin` gets no setting, and a failed write gives a warning

### Docs

- Tell a contributor to run `git remote set-head origin develop` after a clone

## [0.5.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.5.0 "2026-12-21")

### Feature

- Add `tern-wt serve`, which runs the requests of its standard input in one process. The plugin keeps one `serve` process for each window, so a call costs no start of Bun. A call with no answer after 120 s starts a new `serve` process for the next calls, and a reload of the plugin lets a request in flight finish
- Add `tern-wt warm` and the `pool` key of the options file. A new linked worktree moves a ready worktree from `<worktree root>/.pool` and does not copy each file
- Add `remove --dry-run`, which runs each refusal check and changes nothing
- `create --branch` skips the fetch when `FETCH_HEAD` of `origin` changed in the last 120 s, also for an `origin` URL with a user part
- Move a linked worktree to `<worktree root>/.trash` at teardown and delete it in the background
- Close a worktree tab after Tear down passes its checks, and tear the worktree down behind it
- Open a new worktree tab with no second CLI call when each pane folder is in the worktree index

### Fix

- Keep a branch that moved during the teardown of a linked worktree, with `branchKept: "not_deleted"`. Before, `remove` gave `not_merged`

### Docs

- Hold each fact in one file, and replace the ADR files with `docs/decisions.md`

### Config

- Run one `ci` job that selects its check groups from the changed paths
- Run one incremental mutation job for a push to `develop`. 0.4.3 ran 15 shard jobs for each push
- Run a full mutation run in 8 shard jobs for each release branch and each week
- Pin the Tern types to a commit with a sha256 sum. Check each Luau tool download with its sha256 sum
- Get each Vale package from the URL of a release version
- Remove the repository copies of each test file when the file ends. Remove the folders of a stopped test run after 6 hours

## [0.4.3](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.4.3 "2026-12-20")

### Fix

- Give `path_conflict` when `create` tried to remove a stale checkout lock and that lock is there again. Before, `create` removed that lock again
- Compare the sizes of two files first when a teardown compares the files of a worktree

### Config

- Run the mutation tests in CI as 15 shard jobs, balanced by the mean time of 3 or more runs. A run ends after 5 to 6 minutes, against 7 to 8 minutes before
- Make a test kill each mutant. Data sets a limit for each loop that a mutant made endless, so no mutant ends by the timeout of Stryker
- Pin StyLua 2.7.0 and luau-lsp 1.71.0 in CI
- The release gate checks that a release branch changes only `*.md` files and `plugin.toml`. On a pull request, the gate job has the name `Pull request gate`
- Do not block a black-box test on `bin/tern-wt`, so the test limit stops a process that does not end

