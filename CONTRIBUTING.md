# Contributing to tern-worktrees

This page tells you how to change `tern-worktrees`: the tools, the gates, CI, the layout, the tests and the review rules. The [design page](docs/README.md) tells how the plugin works, [decisions](docs/decisions.md) tells why, and the [glossary](docs/GLOSSARY.md) holds the terms.

## Setup

| Tool | Version | Install |
| --- | --- | --- |
| Vite+ (`vp`) | The version of `vite-plus` in `package.json` | The [Vite+ guide](https://viteplus.dev/guide/). `vp` runs the bun version of `devEngines` in `package.json`. |
| git and `gh` | A current release | Homebrew. |
| StyLua, luau-lsp, Lune, `selene` | 2.7.0, 1.71.0, 0.11.0, 0.33.0 | The release of each tag. Homebrew has only Lune 0.10.5. |

The setup action `.github/actions/setup/action.yml` downloads the Luau tools by these tags, checks each zip with its sha256 sum, and caches the tools with the Tern types, the Vale packages and the Vale grammar. Change a tag and its sum there and in this table in the same commit.

### Install the dependencies

In the checkout, run `vp install`. Its `prepare` script does two things:

- `vp config` installs the pre-commit hook of `.vite-hooks/` and writes the Vite+ block of `AGENTS.md`.
- `vale sync` downloads the Vale packages of `.vale.ini` and the `typescript` grammar, with which Vale finds the comments in TypeScript files. It runs when `.vale.ini` or the Vale version changed, or when a package folder or the grammar is missing. Git ignores these files.

`.vale.ini` names each package by the URL of a release version, with no sum, because `vale sync` cannot check one.

### Tern types

`vp run check:luau` downloads `types/tern.d.luau` from the pinned commit of [stencil-hq/tern](https://github.com/stencil-hq/tern) when the file is missing or has a different sha256 sum, and refuses a download with a different sum. `sh scripts/check-luau.sh --types` only gets the types. To move the pin, change the URL and the sum in that script in one commit.

## Workflow

The repository uses git flow. Start your branch from `develop` and open a pull request into `develop`. It merges with the `squash` or `rebase` method and needs a green `ci` check. A commit subject has the form `type(scope): <gitmoji> Subject`, for example `fix(cli): 🐛 Check the tern-wt folder`.

The pre-commit hook runs `vp staged`: `stylua` on the staged Luau files, `vale` on the staged Markdown and TypeScript files, and `vp check --fix`. It runs no test.

## Gates

| Command | Checks |
| --- | --- |
| `vp check` | The format of Oxfmt, the lint rules of Oxlint with type-aware linting, and the types of TypeScript. |
| `vp run check:luau` | StyLua, luau-lsp, `selene`, and 500 code lines or less for each Luau file. |
| `vp run test:luau` | The Luau tests in `test/luau/`, with Lune. |
| `vp run lint:prose` | Each Markdown and TypeScript file, with Vale. |
| `vp test --coverage` | The Vitest projects. Coverage of `src/` must be 100% for statements, branches, functions and lines. |
| `vp run test.mutation` | The mutation tests of `src/`, with Stryker. The score must be 100. |

`sh scripts/ci.sh --all` runs the first five at the same time and prints one log for each. Before a pull request, run it, and run the mutation tests on the folders that you changed:

```sh
vp run test.mutation -- --mutate 'src/<dir>/**/*.ts,!src/**/test/**'
```

Keep `!src/**/test/**` in the list, because `--mutate` replaces the list of `stryker.config.json`. The script gives Stryker a temporary `HOME`, Tern folder and Tern socket, so no mutant touches your machine.

## CI

`.github/workflows/ci.yml` has three jobs:

| Job | Runs for | Runs |
| --- | --- | --- |
| `ci` | A pull request, and a push of a `hotfix/**` branch | `sh scripts/ci.sh HEAD^1 HEAD` on a pull request: the changed paths select the groups `check`, `test`, `luau` and `prose`. A change in `.github/`, `scripts/`, `patches/`, `package.json` or `bun.lock` selects each group. A change in `skills/` or `lib/` selects `test`, because the CLI tests read those files. `tern.yml`, `.luaurc`, `.styluaignore`, a `*.lua` file and `test/fixtures/` select `luau`, and `.gitignore` selects `luau` and `prose`. A hotfix runs `--all`. |
| `Mutation testing` | A push to `develop` or `release/**`, a weekly schedule, and a manual run | On `develop`, one job runs `vp run test.mutation` with the incremental file of the cache. A release branch, the schedule and a manual run are a full run with `--force` in 8 shard jobs. `scripts/mutation-shard.sh` deals the files of the `mutate` list of `stryker.config.json` to the shards, largest first. |
| `Release gate` | A push or a manual run of `release/**`, `hotfix/**` or `wiki-sync`. No pull request runs it. | On `release/**`, `scripts/release-paths.sh` permits only `*.md` files and `plugin.toml`, and the gate needs a green `Mutation testing` of the same run. On `hotfix/**` it follows `ci`. On `wiki-sync` it passes only when the branch changed only `docs/`. |

The `develop` ruleset needs `ci`, and the `main` ruleset needs `Release gate`. The workflow has no `paths:` filter, because a check that a ruleset needs stays pending when it does not run. A push to `main` runs no job.

## Source layout

`bin/tern-wt` starts `src/bin.ts` with bun. `src/cli/` holds `main` and the command table, `src/core/` the processes, the plan runner and the repository references, and `src/git/`, `src/github/`, `src/config/`, `src/omp/`, `src/ovnfs/`, `src/tern/` and `src/worktree/` the steps of each domain. `src/commands/<name>/<name>.ts` exports the `run` of one command. A command that changes things also has `facts.ts` and a pure `plan.ts`. A helper that two commands share goes into a domain folder. An import of `src/` uses the `@/` alias and the `.ts` suffix. `src/` imports only `node:*` and `@/` modules, because an installed plugin has no `node_modules`.

## Lint rules

`oxlint.config.ts` sets the Ultracite presets `core`, `vitest`, `landmines` and `anti-slop` with type-aware linting, `complexity` and `sonarjs/cognitive-complexity` 15 for each function, `max-lines` 500 for each file without blank lines and comments, and imports of the test functions from `vite-plus/test`. A `plan.ts` cannot import `node:fs`, `node:child_process` or `@/core/proc/proc`. A file of `test/` other than `test/harness/` imports no module of `src/`. A comment is a one-line `/** */` on an export or a `NOTE:` line. The cause of a design decision goes into `docs/decisions.md`. To pass a gate, change the code. Do not add a disable directive, an exception or a lower limit before you ask in the pull request.

## Tests

- A **table test** gives a pure function, for example a `plan.ts` or a parser of git output, one row for each decision.
- A **scenario test** in `src/<dir>/test/` copies a template repository of `test/harness/global-setup.ts` with `useRepo` of `test/harness/repo.ts`, and calls `main` in the process. A test that needs no repository uses `useHome`: a new `HOME` with the same fakes and no repository copy. git is real. `gh`, `omp`, `ovnfs`, `tern`, `ps` and `pgrep` are in-process fakes of `test/harness/tools.ts` (`fakeTool`, `fakeOvnfs`), and `failGit` makes one git call fail.
- A **contract test** in `test/contract.blackbox.test.ts` starts `bin/tern-wt` for one success row and one error row of each command. `test/launcher.blackbox.test.ts` checks the launcher. Add a black-box case only for a behavior that only a process shows.
- The `repo` project runs `test/ci/*.test.ts`, which check the scripts of the repository and the versions in `package.json` that `vite-plus` sets. Run one project with `vp test --project whitebox`.

Each test has the 5 s of Vitest and no fixed sleep: await the operation. A black-box test uses no fake timer. `useRepo` and `useHome` point `HOME`, `TERN_WT_HOME`, the Tern folders and the omp and ovnfs paths at the folder of the test. Each test file starts the removal of its copies when it ends, and the run removes its folder at the end. The global setup also removes each `tern-wt-templates-*` folder of the temp folder that is older than 6 hours: a stopped run left it. When the first removal fails, for example on a folder that a test made unreadable, the removal gives the owner back the permissions and removes the folder again. `test/harness/tools.ts` sets `TERN_BIN` and `TERN_EXE` to `/usr/bin/false` and `GIT_CEILING_DIRECTORIES` for each white-box worker. A black-box test gets its environment from its harness copy (`copyTemplate`). No test has network: ssh runs `false`, and git refuses the `https`, `http` and `git` transports. A new location that the code reads gets an override in the harness and in the `test.mutation` script in the same commit.

The mutation run tests only the white-box tests. A new function needs a test that kills each mutant. A mutant of a module constant is tested only against the first test of a file, so keep such a constant in its function. Select a skip that depends on the installed git in the test, not for the file. When a mutant ends as `Timeout`, limit its loop by data so that a test fails, and keep `timeoutMS`.

## Luau

The window half is `window.luau` and the modules of `lib/`, and `host.luau` holds the spawn filter. Each module starts with `--!strict`, returns a table, runs nothing at its top level, and registers with Tern in its `install()`. `require("./ui")` in a module of `lib/` loads `lib/ui.luau`, relative to the file that calls it (fact `R1`). Luau has no cyclic `require`: put a hook into `lib/state.luau` and let `window.luau` set it. `selene.toml` and `.luaurc` give the Luau counterparts of the Ultracite rules, and `vp run fmt:luau` formats.

The Luau tests in `test/luau/*.test.luau` load `window.luau` or `host.luau` in a new VM with the fake `tern` of `test/luau/stub.luau`. Its shared helpers are in `test/luau/stub*.luau` and `test/luau/runner.luau`. The fake copies these behaviors that no test on a live Tern examined: `layout:focus` does not switch the session, `layout:unpark` puts a pane only into a tab of the current session, `layout:move_to_new_tab` refuses a parked pane, `sessions:switch` focuses the first pane of the new session, and `close_tab` runs `tab_closed` before it returns and does not run the `close_tab` override again.

Tern loads a linked plugin again on each change of a file in its folder, also in `.git`, and the load drops each open picker. The plugin thus writes no file into its folder. To work on this repository from Tern, link a copy (`git archive HEAD | tar -x -C <dir>`), not the checkout. This also applies during a mutation run, which writes `.stryker-tmp/` and `reports/`. `vp run smoke` (`scripts/smoke.ts`) is the live check of the plugin against a Tern session daemon of its own.

## Review rules

- One implementation: the CLI is the one implementation of each git, gh and path rule, and Luau calls it. Two Luau copies stay with a test that compares them with `src/config/config.ts`: `DEFAULT_KEYS` of `lib/hotkeys.luau` and the keys of `POLICY` and `CHECKOUT_POLICY` of `lib/teardown.luau`.
- Contracts that meet: a list command shows each value that its action command accepts, also on the second visit of the user. A change of the arguments, output, error codes or step order of a command updates `skills/tern-worktrees/SKILL.md` and the page of `docs/` that holds the fact, in the same commit. Each fact has one home.
- Tests that guard: a guard against a side effect has a test that records no call of that side effect on bad input.

## Docs

`vp run lint:prose` checks Markdown and the comments of TypeScript with Vale. Write short, natural sentences with the terms of the glossary. Vale runs with `--no-skip`: it stops with exit code 2 when `.vale.ini` names a rule that does not exist or when the grammar is missing. Only errors fail the gate. `bunx vale --no-skip <file>` also shows the suggestions.

`styles/Simplify/` is a copy of the plain-language style [vale-simplify](https://github.com/riicodespretty/vale-simplify) 4.0.0, and its [style guide](styles/Simplify/README.md) explains each alert. Do not edit the copy, because an update replaces it. A project name or term that Vale does not know goes into `styles/config/vocabularies/Base/accept.txt`.

CI publishes `docs/` to the wiki on each push to `main`, so each file name in `docs/` is unique. A wiki edit comes back as the `wiki-sync` pull request into `main`.

## Dependencies

Each week, Dependabot opens pull requests into `develop` for new versions of the npm packages and the GitHub Actions. It skips a version from the last 3 days, but it does not examine the age of the indirect packages that an update adds. GitHub reads `.github/dependabot.yml` only from `main`, so a change of that file has no effect before the next release.

- A `vite-plus` pull request fails in CI until you complete it, because Dependabot cannot change the `vite` alias and the `overrides`. On its branch, run `bun install` and `vp test run test/ci/toolchain.test.ts`. The output shows the correct version of each entry. Write these versions in `package.json`, run `bun install` again and push the result. Do not run `vp migrate`, because it removes `oxlint`, `oxfmt` and `oxlint-tsgolint` from `package.json`.
- Dependabot ignores `vitest`, `@vitest/coverage-v8`, `oxlint` and `oxfmt`, because they change with `vite-plus`.
- GitHub does not read `bun.lock`, so it gives no alert for an indirect package. `bun audit` shows these advisories. `bun audit fix` changes a package only when one permitted version corrects all its advisories. For a package that it skips, `bun update <package> --minimum-release-age=259200` installs the newest permitted version.
- A security pull request for a GitHub Action goes into `main`, and the ruleset of `main` refuses it. Close it and make the change on `develop`.

To update a package manually, change `package.json` and run `bun install --minimum-release-age=259200`. The number is 3 days in seconds.

## Releases

The repository uses [git-flow-next](https://git-flow.sh/) with the settings of `.gitflow`. `main` holds the released code and is the default branch, so `tern plugin install` gets it. After you clone the repository, run `git remote set-head origin develop`. `tern-wt` then starts each new branch at `origin/develop`, and `gh pr create` in the worktree uses `develop` as the base. `develop` holds the next release. A release branch starts from `develop` and changes only `*.md` files and `plugin.toml`. A fix goes into `develop` first, then into the release branch. The tag is the bare version, for example `0.5.0`.

1. `git flow release start 0.5.0`, then set `version` in `plugin.toml` and add `## [0.5.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.5.0 "<date>")` at the top of `CHANGELOG.md`.
2. Commit `chore(release): 🔖 0.5.0`, push with `git push -u origin release/0.5.0`, and open the pull request with `gh pr create --base main --head release/0.5.0 --fill`.
3. When `Release gate` is green, merge with `gh pr merge --merge`. Then `git checkout main && git pull` and `git flow release finish 0.5.0 -m 0.5.0`, which tags the merge commit, merges `main` into `develop` and pushes.
4. `gh release create 0.5.0 --verify-tag --title 0.5.0 --notes-file <notes>` with the notes of the changelog entry.

A hotfix uses `git flow hotfix start` and `finish` from `main`, and its gate follows `ci`. The `develop` ruleset lets the `admin` and `maintain` roles bypass it, so that a finish can push the merge into `develop`. The `main` ruleset has no bypass.
