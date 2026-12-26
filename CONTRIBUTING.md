# Contributing to tern-worktrees

This page explains how to change `tern-worktrees`: the tools, the gates, CI, the layout, the tests and the review rules. The [design page](docs/README.md) explains how the plugin works, [decisions](docs/decisions.md) explains why, and the [glossary](docs/GLOSSARY.md) defines the terms.

## Setup

| Tool | Version | Install |
| --- | --- | --- |
| Vite+ (`vp`) | The version of `vite-plus` in `package.json` | The [Vite+ guide](https://viteplus.dev/guide/). `vp` runs the bun version of `devEngines` in `package.json`. |
| git and `gh` | A current release | Homebrew. |
| StyLua, luau-lsp, Lune, `selene` | 2.7.0, 1.71.0, 0.11.0, 0.33.0 | The release with that tag. Homebrew has only Lune 0.10.5. |

The setup action `.github/actions/setup/action.yml` downloads the Luau tools by these tags, verifies the sha256 sum of each zip, and caches the tools with the Tern types, the Vale packages and the Vale grammar. When you change a tag, change its sum there and the version in this table in the same commit.

### Install the dependencies

In the checkout, run `vp install`. Its `prepare` script does two things:

- `vp config` installs the pre-commit hook of `.vite-hooks/` and writes the Vite+ block of `AGENTS.md`.
- `vale sync` downloads the Vale packages of `.vale.ini` and the `typescript` grammar, which Vale uses to find the comments in TypeScript files. It runs when the packages of `.vale.ini`, the languages that its globs name or the Vale version have changed, or when a package folder or the grammar is missing. Git ignores these files.

`.vale.ini` names each package by the URL of a release version that ends with `#sha256:<sum>`. `vale sync` rejects a package whose sum does not match, but it cannot verify the grammar. When you change a version, change its sum in the same commit: `curl -fsSL <url> | shasum -a 256` prints the sum.

### Tern types

`vp run check:luau` downloads `types/tern.d.luau` from the pinned commit of [stencil-hq/tern](https://github.com/stencil-hq/tern) when the file is missing or has a different sha256 sum, and rejects a download whose sum does not match. `sh scripts/check-luau.sh --types` stops after this step. To move the pin, change the URL and the sum in that script in one commit.

## Workflow

The repository uses git flow. Start your branch from `develop` and open a pull request into `develop`. Pull requests merge with the `squash` or `rebase` method and need a green `ci` check. A commit subject has the form `type(scope): <gitmoji> Subject`, for example `fix(cli): 🐛 Check the tern-wt folder`.

The pre-commit hook runs `vp staged`: `stylua` on the staged Luau files, `vale` on the staged Markdown and TypeScript files, and `vp check --fix`. It does not run any tests.

## Gates

| Command | Checks |
| --- | --- |
| `vp check` | The format of Oxfmt, the lint rules of Oxlint with type-aware linting, and the types of TypeScript. |
| `vp run check:luau` | StyLua, luau-lsp, `selene`, and a limit of 500 code lines for each Luau file. |
| `vp run test:luau` | The Luau tests in `test/luau/`, with Lune. |
| `vp run lint:prose` | Every Markdown and TypeScript file outside `styles/`, with Vale. |
| `vp test --coverage` | The Vitest projects. Coverage of `src/` must be 100% for statements, branches, functions and lines. |
| `vp run test.mutation` | The mutation tests of `src/`, with Stryker. The score must be 100. |

`sh scripts/ci.sh --all` runs the first five in four groups at the same time and prints one log for each group. The two Luau commands share a group. Before you open a pull request, run it and the mutation tests for the folders that you changed:

```sh
vp run test.mutation -- --mutate 'src/<dir>/**/*.ts,!src/**/test/**'
```

Keep `!src/**/test/**` in the list, because `--mutate` replaces the list of `stryker.config.json`. The script runs Stryker with a temporary `HOME`, Tern folder and Tern socket, so that no mutant touches your machine.

## CI

`.github/workflows/ci.yml` has three jobs:

| Job | Runs for | Runs |
| --- | --- | --- |
| `ci` | A pull request, and a push of a `hotfix/**` branch | `sh scripts/ci.sh HEAD^1 HEAD` on a pull request, where the changed paths select the groups `check`, `test`, `luau` and `prose`. A hotfix runs `--all`. |
| `Mutation testing` | A push to `develop` or `release/**`, a weekly schedule, and a manual run | On `develop`, one job runs `vp run test.mutation` with the incremental file from the cache. A release branch, the schedule and a manual run do a full run with `--force` in 8 shard jobs. `scripts/mutation-shard.sh` distributes the files in the `mutate` list of `stryker.config.json` among the shards, largest first. |
| `Release gate` | A push or a manual run of `release/**`, `hotfix/**` or `wiki-sync`. Pull requests do not run it. | On `release/**`, `scripts/release-paths.sh` allows only `*.md` files and `plugin.toml` to change, and the gate requires a green `Mutation testing` in the same run. On `hotfix/**` it passes only when `ci` passes. On `wiki-sync` it passes only when the branch changed only `docs/`. |

The next table shows some changed paths and the groups that they select. `check` always runs, and a path can select more groups than its row shows: a `*.luau` file in `lib/` also selects `luau`, and `test/fixtures/` also selects `test`.

| Changed path | Groups |
| --- | --- |
| `.github/`, `scripts/`, `patches/`, `package.json`, `bun.lock` | All groups |
| `skills/`, `lib/` | `test`, because the CLI tests read those files |
| `tern.yml`, `.luaurc`, `.styluaignore`, a `*.lua` file, `test/fixtures/` | `luau` |
| `.gitignore` | `luau` and `prose` |

The `develop` ruleset requires `ci`, and the `main` ruleset requires `Release gate`. The workflow has no `paths:` filter, because a required check stays pending when it does not run. A push to `main` does not start this workflow.

## Source layout

`bin/tern-wt` starts `src/bin.ts` with bun. The folders of `src/` are:

- `src/cli/`: `main` and the command table.
- `src/core/`: the processes, the plan runner and the repository references.
- `src/git/`, `src/github/`, `src/config/`, `src/omp/`, `src/ovnfs/`, `src/tern/` and `src/worktree/`: the steps of each domain. A helper that two commands share goes into a domain folder.
- `src/commands/<name>/`: one folder for each command. `<name>.ts` exports its `run`. A command that changes things also has `facts.ts` and a pure `plan.ts`.

Imports in `src/` use the `@/` alias and the `.ts` suffix. `src/` imports only `node:*` and `@/` modules, because an installed plugin has no `node_modules`.

## Lint rules

`oxlint.config.ts` sets these rules:

- The Ultracite presets `core`, `vitest`, `landmines` and `anti-slop`, with type-aware linting.
- `complexity` and `sonarjs/cognitive-complexity`: a maximum of 15 for each function.
- `max-lines`: a maximum of 500 for each file, not counting blank lines and comments.
- The test functions come from `vite-plus/test`.
- A `plan.ts` cannot import `node:fs`, `node:child_process` or `@/core/proc/proc`.
- A file in `test/` but outside `test/harness/` cannot import a module of `src/`.

A comment is either a one-line `/** */` on an export or a `NOTE:` line. The reason for a design decision goes into `docs/decisions.md`.

To pass a gate, change the code. Ask in the pull request before you add a disable directive, an exception or a lower limit.

## Tests

### Test layers

- A **table test** has one row for each decision of a pure function, for example a `plan.ts` or a parser of git output.
- A **scenario test** in `src/<dir>/test/` copies a template repository of `test/harness/global-setup.ts` with `useRepo` of `test/harness/repo.ts`, and calls `main` in the process. A test that does not need a repository uses `useHome`, which creates a new `HOME` with the same fakes but without a repository copy. git is real. `gh`, `omp`, `ovnfs`, `tern`, `ps` and `pgrep` are in-process fakes of `test/harness/tools.ts` (`fakeTool`, `fakeOvnfs`), and `failGit` makes one git call fail.
- A **contract test** in `test/contract.blackbox.test.ts` starts `bin/tern-wt` for one success row and one error row of each command. `test/launcher.blackbox.test.ts` checks the launcher. Add a black-box test only for behavior that is visible only when the CLI runs as a process.
- The `repo` project runs `test/ci/*.test.ts`, which check the scripts of the repository and the versions in `package.json` that `vite-plus` sets. Run one project with `vp test --project whitebox`.

### Isolation and cleanup

Every test has the 5 s time limit of Vitest and must not use a fixed sleep: await the operation instead. A black-box test does not use fake timers.

The harness isolates tests from your files, your tools and the network:

- `useRepo` and `useHome` point `HOME`, `TERN_WT_HOME`, the Tern folders and the omp and ovnfs paths at the folder of the test.
- `test/harness/tools.ts` sets `TERN_BIN` and `TERN_EXE` to `/usr/bin/false` and `GIT_CEILING_DIRECTORIES` for each white-box worker. A black-box test gets its environment from its harness copy (`copyTemplate`).
- No test has network access: ssh runs `false`, and git refuses the `https`, `http` and `git` transports.
- A new location that the code reads needs an override in the harness and in the `test.mutation` script in the same commit.

The harness also removes the folders of the tests:

- When a test file ends, it starts to remove its copies. The run removes its folder at the end.
- The global setup removes every `tern-wt-templates-*` folder in the temp folder that belongs to the current user and is older than 6 hours, because a stopped run left it behind.
- When the first removal fails, for example because a test made a folder unreadable, the harness restores the permissions of the owner and tries the removal a second time.

### Mutation run

The mutation run tests only the white-box tests. A new function needs tests that kill all its mutants. A mutant of a module constant is tested only against the first test of a file, so keep such a constant inside its function. When a skip depends on the installed git, apply it in the test, not to the whole file. When a mutant ends as `Timeout`, limit its loop by data so that a test fails, and leave `timeoutMS` unchanged.

## Luau

### Modules

The window half is `window.luau` and the modules of `lib/`, and `host.luau` contains the spawn filter. Each module starts with `--!strict`, returns a table, does not run anything at its top level, and registers with Tern in its `install()`. `require("./ui")` in a module of `lib/` loads `lib/ui.luau`, relative to the file that calls it (fact `R1`). Luau does not support a cyclic `require`: put a hook into `lib/state.luau` and let `window.luau` set it. `selene.toml` and `.luaurc` define the Luau counterparts of the Ultracite rules, and `vp run fmt:luau` formats the Luau files.

### Luau tests

The Luau tests in `test/luau/*.test.luau` load `window.luau` or `host.luau` in a new VM with the fake `tern` of `test/luau/stub.luau`. Its shared helpers are in `test/luau/stub*.luau` and `test/luau/runner.luau`. The fake copies these behaviors, which no test has verified on a live Tern:

- `layout:focus` does not switch the session.
- `layout:unpark` puts a pane only into a tab of the current session.
- `layout:move_to_new_tab` refuses a parked pane.
- `sessions:switch` focuses the first pane of the new session.
- `close_tab` runs `tab_closed` before it returns and does not run the `close_tab` override again.

### Work on the plugin from Tern

Tern reloads a linked plugin whenever a file in its folder changes, even in `.git`, and the reload discards every open picker. For this reason, the plugin does not write any files into its folder. To work on this repository from Tern, link a copy (`git archive HEAD | tar -x -C <dir>`), not the checkout. This also applies during a mutation run, which writes `.stryker-tmp/` and `reports/`. `vp run smoke` (`scripts/smoke.ts`) is the live check of the plugin against its own Tern session daemon.

## Review rules

- One implementation: the CLI is the only implementation of every git, gh and path rule, and Luau calls it. Two Luau copies remain, with a test that compares them with `src/config/config.ts`: `DEFAULT_KEYS` of `lib/hotkeys.luau` and the keys of `POLICY` and `CHECKOUT_POLICY` of `lib/teardown.luau`.
- Contracts that meet: a list command shows every value that its action command accepts, even on the second visit of the user. A change to the arguments, output, error codes or step order of a command also updates `skills/tern-worktrees/SKILL.md` and the page of `docs/` that contains the fact, in the same commit. Every fact has one home.
- Tests that guard: a guard against a side effect has a test that verifies that bad input does not cause a call of that side effect.

## Docs

`vp run lint:prose` checks Markdown and the comments of TypeScript with Vale. Write short, natural sentences with the terms of the glossary. Vale runs with `--no-skip`: it stops with exit code 2 when `.vale.ini` names a rule that does not exist or when the grammar is missing. Only errors fail the gate. `bunx vale --no-skip <file>` also shows the suggestions.

`styles/Simplify/` is a copy of the plain-language style [vale-simplify](https://github.com/riicodespretty/vale-simplify) 4.0.0, and its [style guide](styles/Simplify/README.md) explains each alert. Do not edit the copy, because an update replaces it. A project name or term that Vale does not know goes into `styles/config/vocabularies/Base/accept.txt`.

CI publishes `docs/` to the wiki on every push to `main`, so each file name in `docs/` is unique. A wiki edit comes back as the `wiki-sync` pull request into `main`.

## Dependencies

Every week, Dependabot opens pull requests into `develop` for new versions of the npm packages and the GitHub Actions. It skips versions from the last 3 days, but it does not check the age of the indirect packages that an update adds. GitHub reads `.github/dependabot.yml` only from `main`, so a change to that file has no effect until the next release.

- A `vite-plus` pull request fails in CI until you complete it, because Dependabot cannot change the `vite` alias and the `overrides`. Complete it on its branch:
  1. Run `bun install` and `vp test run test/ci/toolchain.test.ts`. The output shows the correct version of each entry.
  2. Write these versions in `package.json`, run `bun install` again and push the result.

  Do not run `vp migrate`, because it removes `oxlint`, `oxfmt` and `oxlint-tsgolint` from `package.json`.

- Dependabot ignores `vitest`, `@vitest/coverage-v8`, `oxlint` and `oxfmt`, because they change with `vite-plus`.
- GitHub does not read `bun.lock`, so it does not send an alert for an indirect package. `bun audit` reports these advisories. `bun audit fix` changes a package only when one permitted version fixes all its advisories. For a package that it skips, `bun update <package> --minimum-release-age=259200` installs the newest permitted version.
- A security pull request for a GitHub Action targets `main`, and the ruleset of `main` rejects it. Close it and make the change on `develop`.

To update a package manually, change `package.json` and run `bun install --minimum-release-age=259200`. The number is 3 days in seconds.

`trustedDependencies` in `package.json` names only `@vale-cli/vale`, which does not have an install script, so `bun install` blocks the install script of every other package. An empty list does not work: bun 1.4.2 does not write it to `bun.lock`, and the next install then uses the default list of Bun. Add a package to the list only when it needs its script.

## Releases

### Branches and tags

The repository uses [git-flow-next](https://git-flow.sh/) with the settings of `.gitflow`. `main` contains the released code and is the default branch, so `tern plugin install` gets it. After you clone the repository, run `git remote set-head origin develop`. `tern-wt` then starts each new branch at `origin/develop`, and `gh pr create` in the worktree uses `develop` as the base. `develop` contains the next release. A release branch starts from `develop` and changes only `*.md` files and `plugin.toml`. A fix goes into `develop` first, then into the release branch. The tag is the bare version, for example `0.5.0`.

### Release steps

1. Run `git flow release start 0.5.0`, then set `version` in `plugin.toml` and add `## [0.5.0](https://github.com/riicodespretty/tern-worktrees/releases/tag/0.5.0 "<date>")` at the top of `CHANGELOG.md`.
2. Commit `chore(release): 🔖 0.5.0`, push with `git push -u origin release/0.5.0`, and open the pull request with `gh pr create --base main --head release/0.5.0 --fill`.
3. When `Release gate` is green, merge with `gh pr merge --merge`. Then run `git checkout main && git pull` and `git flow release finish 0.5.0 -m 0.5.0`. The second command tags the merge commit, merges `main` into `develop` and pushes.
4. Run `gh release create 0.5.0 --verify-tag --title 0.5.0 --notes-file <notes>`, where `<notes>` is a file with the notes of the changelog entry.

### Hotfixes and rulesets

A hotfix uses `git flow hotfix start` and `finish` from `main`, and its gate passes only when `ci` passes. The `develop` ruleset lets the `admin` and `maintain` roles bypass it, so that a finish can push the merge into `develop`. The `main` ruleset has no bypass.
