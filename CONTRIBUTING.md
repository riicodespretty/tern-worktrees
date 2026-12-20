# Contributing to tern-worktrees

This page tells you how to change `tern-worktrees`: the tools, the gates, the layout of the code, the two test layers, the mutation tests and the rules for the Luau code and the docs. The [design page](docs/README.md) tells how the plugin works and why, and the terms are in the [glossary](docs/GLOSSARY.md).

## Setup

Install these tools:

| Tool | Version | Install |
| --- | --- | --- |
| Vite+ (`vp`) | 1.11.0 | The [Vite+ guide](https://viteplus.dev/guide/). `vp` runs bun 1.4.2, the version that `devEngines` in `package.json` sets, and downloads it when it is missing. |
| git and the GitHub CLI `gh` | A current release | Homebrew. |
| StyLua | 2.7.0 | `brew install stylua`, or the `v2.7.0` release of `JohnnyMorganz/StyLua`. |
| luau-lsp | 1.71.0 | The `1.71.0` release of `JohnnyMorganz/luau-lsp`. |
| Lune | 0.11.0 | The `v0.11.0` release of `lune-org/lune`. Homebrew has only 0.10.5. |
| `selene` | 0.33.0 | `brew install selene`. |

CI installs the same Luau tools in the step `Luau tools` of `.github/workflows/ci.yml`, each by its release tag. To move to a new version of a tool, change the tag in `ci.yml` and this table in the same commit. `vp install` also installs vale, which `vp run lint:prose` runs.

Then, in the checkout:

```sh
vp install
vp config
```

`vp install` installs the packages, and its `prepare` script runs `vp config`. `vp config` installs the pre-commit hook of `.vite-hooks/`. It also writes the Vite+ block of `AGENTS.md` and `GEMINI.md`. The formatter skips that block (`prettier-ignore-start` and `prettier-ignore-end`), so the repository keeps the block as `vp config` writes it, and a setup changes no file.

## Workflow

The repository uses git flow. Start your branch from `develop`, and open a pull request into `develop`. The pull request merges with the `squash` or `rebase` method and needs a green `ci` check. The [releases section](docs/README.md#releases) tells how a release goes from `develop` into `main`.

A commit subject has the form `type(scope): <gitmoji> Subject`, for example `fix(cli): 🐛 Check the tern-wt folder`.

The pre-commit hook runs the fast check and no test. `vp staged` runs `stylua` on the staged Luau files, `vale` on the staged Markdown and TypeScript files, and `vp check --fix` (format, lint and type check). A failed step stops the commit.

CI runs the tests, each job for one event:

| Job | Runs for | Runs |
| --- | --- | --- |
| `ci` | A pull request into `develop`, and a push or a manual run (`workflow_dispatch`) of a `hotfix/**` branch. | The gates of the next section, except the mutation tests. |
| `Mutation shard (N)` and `Mutation testing` | A push to `develop`, and a manual run of a branch other than `wiki-sync`, `release/**` and `hotfix/**`. | The mutation tests, in 15 shards. |
| `Release gate` or `Pull request gate` | Each run. A push run and a manual run give the name `Release gate`, and a pull request run gives `Pull request gate`. | No test. It gives the result for the branch: on `release/**`, `scripts/release-paths.sh` permits only `*.md` files and `plugin.toml`, and `scripts/release-gate.sh` passes only when the `develop` commit that the release started from has a green `Mutation testing` check. On `hotfix/**` and for a pull request into `develop` it follows `ci`. On `wiki-sync` it passes only when the branch changed only `docs/`. On each other branch it follows `Mutation testing` of the same run. |

A push to `main` runs no job. Thus run the gates on your machine before you open a pull request. A mutant that survives in `develop` stops the next release, so also run the mutation tests on the files that you changed.

## Gates

| Command | Checks |
| --- | --- |
| `vp check` | The format of Oxfmt, the lint rules of Oxlint with type-aware linting, and the types of TypeScript. `vp check --fix` corrects the format and each lint error that has a fix. |
| `vp run check:luau` | The format of StyLua, the types and the lints of luau-lsp, the lints of `selene`, and the limit of 500 code lines for each Luau file. |
| `vp run test:luau` | The Luau tests in `test/luau/`, with Lune. |
| `vp run lint:prose` | Each Markdown and TypeScript file, with vale. |
| `vp test --coverage` | The white-box, black-box and `repo` tests. Coverage of `src/` must be 100% for statements, branches, functions and lines. |
| `vp run test.mutation` | The mutation tests of `src/`, with Stryker. The mutation score must be 100. |

Before a pull request, run the first 5 commands. Run the mutation tests on the folders that you changed:

```sh
vp run test.mutation -- --mutate 'src/<dir>/**/*.ts,!src/**/test/**'
```

Keep `!src/**/test/**` in the list, because `--mutate` replaces the list of `stryker.config.json`. The script `test.mutation` gives Stryker a temporary `HOME`, Tern folder and Tern socket, so no mutant touches your machine. Stryker writes its report to `reports/mutation/`.

## Source layout

`bin/tern-wt` starts `src/bin.ts` with bun. The code of the CLI is in one folder for each domain and one folder for each command:

| Folder | Holds |
| --- | --- |
| `src/cli/` | `main`, the command loader and the help text. |
| `src/core/` | Processes, JSON output, the inspection pool and the parse of a repository reference. It imports no other folder of `src/`. |
| `src/git/` | The git steps. `src/git/commits/` holds the reads of commits, and `src/git/submodules/` the reads of submodules. |
| `src/github/` | The `gh` steps and the issue reads. |
| `src/config/` | The options file and the paths. |
| `src/omp/`, `src/ovnfs/`, `src/tern/` | The steps of each of these programs. `src/ovnfs/` also holds the folder of each checkout and its lock. |
| `src/worktree/` | Work to lose and Relocate. |
| `src/commands/<name>/` | One command. `<name>.ts` exports `run` and no other function. The other files of the folder hold the types and the steps of the command. |

`src/cli/cli.ts` loads the module `src/commands/<name>/<name>.ts` of a command. A new command thus needs its folder and a file of the same name.

An import of a module of `src/` uses the `@/` alias and the `.ts` suffix, for example `import { lines } from "@/git/git.ts";`. The lint rule of `lint/no-relative-import-paths.ts` rejects a relative path and fixes it. A test file imports a file of `test/` with the `@test/` alias. `src/` imports only `node:*` modules and `@/` modules, because an installed plugin has no `node_modules`.

A new module goes into the folder of its domain. A helper that two commands share goes into a domain folder, not into a command folder. A new folder of `src/` also needs a mutation shard: see [Mutation shards](#mutation-shards).

## Lint rules

`oxlint.config.ts` sets the lint rules:

- The Ultracite presets `core`, `vitest`, `landmines` and `anti-slop`, and the plugins `github`, `jsdoc`, `sonarjs` and `tsdoc`.
- `vite-plus/prefer-vite-plus-imports`: import the test functions from `vite-plus/test`, not from `vitest`.
- `complexity` 15 and `sonarjs/cognitive-complexity` 15 for each function. To meet the limit, move a step into a helper with a name that tells its purpose.
- `max-lines` 500 for each file, with no count of blank lines and comments. To meet the limit, split the file along its parts.
- Comments: a doc comment (`/** */`) on an exported declaration, a lint directive, and a single-line `// SAFETY:` or `// WARNING:` comment. The lint rules reject each other comment. Each type assertion has a `// SAFETY:` comment that tells why it is safe.
- No return type on a function with a body. A type predicate and a `never` return type stay. When the inferred type is wider than the contract, use `satisfies` at the return.

Type-aware linting is on in `vp check`, in `vp run check` (`ultracite check`) and in the editor settings of `.vscode/settings.json` and `.zed/settings.json`.

To pass a gate, change the code. Do not add a lint disable directive, an exception to a rule or a lower limit. When a rule seems incorrect for one line, ask in the pull request first. `git grep -nE "(eslint|oxlint)-disable"` lists the directives that the code has.

## Tests

The tests have two layers:

- A **white-box test** calls `main`, the `run` of a command or a function of a module in the test process. Its file is in the folder of the module: `src/<dir>/test/<name>.test.ts`. The white-box tests alone keep coverage and the mutation score at 100, and the mutation run runs only them.
- A **black-box test** starts `bin/tern-wt` as a process with `spawnCli` of `test/sandbox.test-utils.ts`, and checks what a caller of the process sees: the exit status, standard output, standard error and the files on disk. Its file is `test/<name>.blackbox.test.ts`, and it imports no module of `src/`. Each documented behavior of a command has one black-box case. The sources of these behaviors are `skills/tern-worktrees/SKILL.md`, `docs/Command-line.md`, `docs/Options-file.md` and `docs/Usage.md`.

The Vitest projects of `vitest.config.ts` are `whitebox`, `blackbox` and `repo`. The `repo` project runs `test/ci/*.test.ts`, which check the files of the repository. Run one project with `vp test --project whitebox`.

File names:

| Name | Holds |
| --- | --- |
| `*.test.ts` | White-box tests, and the tests of `test/ci/`. |
| `*.blackbox.test.ts` | Black-box tests. |
| `*.test-utils.ts` | Helpers that two or more test files share. A helper of one test file stays in that file. |
| `*.fixture.ts` | Code that builds a fixture, for example `scripts/repo.fixture.ts`, which the tests and the smoke test use. |

`test/fixtures/bin/` holds the fake `gh`, `omp`, `ovnfs` and `tern`, which write a log of each call. `test/fixtures/contract/` holds the contract fixtures of the plugin and the CLI. The two layers and the Luau tests use them.

Rules for each test:

- No test double. Pass each seam as a parameter with the real implementation as its default, for example the `load` parameter of `main` in `src/cli/cli.ts` or the `LinkHost` of `src/commands/setup/setup.ts`. The test passes its own function, and the real file system or process does the work.
- No raised timeout. Each test has 5 s, the default of Vitest. When a test is slow, build its fixture one time in `beforeAll`.
- No fixed sleep. Await the operation, or a signal of a real process, for example a FIFO of `fifos` in `test/sandbox.test-utils.ts`.
- `spawnCli` and `runCli` return a promise. When a test fails before its `bin/tern-wt` process stops, the sandbox kills the process.
- A black-box test uses no fake timer: the lint rule `vitest/no-restricted-vi-methods` rejects one in a black-box test and in a `*.test-utils.ts` file of `test/`. A white-box test can use a fake timer for a timer of the code that it tests.
- `useSandbox` of `test/sandbox.test-utils.ts` points each folder that the code reads from an environment variable at a temporary folder: the Tern config folder, the plugin data folder, the `tern-wt` folder and `TMPDIR`. It puts the fake `tern`, `gh`, `omp` and `ovnfs`, the real git and the real Bun binary first on `PATH`. It does not change `HOME`. A test that needs a different home sets `HOME` itself, as `useCliSandbox` of `test/blackbox.test-utils.ts` does. The script `test.mutation` points `HOME` at a temporary folder.

A test gets a git repository fast from a template, which `test/git-template.test-utils.ts` builds one time for each test file and copies for each test:

- Call `prepareRepos` in `beforeAll` and `useSandbox()` in `beforeEach`. Then `tmpRepo(name, ...pushed)` of `test/sandbox.test-utils.ts` gives a copy of a clone and its bare `origin`, with `main` pushed to each branch of `pushed`. `tmpRepo` fails when the test file did not call `prepareRepos`, so that no test pays for the build.
- For a repository of a different shape, write a `Template` with a `name` and a `build` function. Call `prepareTemplate(template)` in `beforeAll`, so that no test pays for the build. In each test, call `copyTemplate(template, dest)` when the commits of the template hold no path of the template. Else call `restoredTemplate(template)` of `test/sandbox.test-utils.ts`, which copies the template back to the folder that it was built in.
- `submoduleRepo` and `nestedSubmodules` of `test/sandbox.test-utils.ts` give repositories with submodules from a template. Call `prepareSubmoduleRepo` or `prepareNestedSubmodules` in `beforeAll`.

## Mutation testing

`vp run test.mutation` mutates each file of `src/`, but not `src/bin.ts` and the test folders, and runs the white-box tests against each mutant. `vp run test.mutation -- --mutate '<globs>'` mutates only the files of the globs, as the [Gates](#gates) section shows. A new function needs a test that kills each of its mutants.

### Mutation shards

CI splits the mutation run into shard jobs, and the job `Mutation testing` is green only when each shard is green. [ADR-0015](docs/adr/0015-mutation-shards-by-measured-directory-time.md) records the decision, and [the mutation shards section](docs/README.md#mutation-shards) holds the shard list and the steps to balance the shards again with trial runs on CI. The rules:

- A shard names folders only, with a glob of the form `src/<dir>/*.ts` or `src/<dir>/**/*.ts`. It names no single file, no line range and no negation.
- Each source file of `src/` is in exactly one shard.
- CI has 15 shards. Each `include` entry of the `mutation` job of `.github/workflows/ci.yml` has a `mutate` value: a comma list of globs.
- A new folder of `src/` is in no shard until a `mutate` value names it, and `test/ci/mutation-shards.test.ts` fails until then.
- To add a folder, append its glob to the `mutate` value of the shard with the smallest mean job seconds over the last CI runs.
- When that shard then has the largest mean, balance the shards again with the steps of [the mutation shards section](docs/README.md#mutation-shards).
- When the parent folder of the new folder uses `src/<dir>/**/*.ts`, the new folder is in that shard with no change.
- A mutant that ends as `Timeout` shows a loop that one mutation can make endless. Limit the loop by data, so that a test fails. Do not lower `timeoutMS` of `stryker.config.json`.
- Balance the shards with the job seconds of trial runs on CI. Run each candidate layout 3 times, and compare the mean of each shard over all runs with the same globs. Do not use counts of mutants or an estimate from the `duration` values of a different layout.

## Luau

The plugin has a window half and a host half in Luau. `window.luau` is the entry file of the window half: it loads the modules of `lib/`, which hold the code ([ADR-0016](docs/adr/0016-window-modules-in-lib.md)). `host.luau` holds the spawn filter.

- Each module of `lib/` starts with `--!strict` and returns a table. It runs nothing at its top level except to set its own local state. A module that registers something with Tern does it in its `install()` function, and `window.luau` calls it.
- In `window.luau`, `require("./lib/state")` loads `lib/state.luau`. In a module of `lib/`, `require("./ui")` loads `lib/ui.luau`. The path has no `.luau` suffix, it resolves relative to the file that calls `require`, and it must stay in the plugin folder. Each `require` of one module gives the same table. Fact `R1` of `docs/ovnfs-facts.md` records this.
- Luau has no cyclic `require`. When two modules need each other, put a hook into the table of `lib/state.luau`, and let `window.luau` set it.
- The plugin writes no file into its folder, because Tern loads a linked plugin again when a file in its folder changes.

The Luau lint rules match the Ultracite rules where a Luau tool has a counterpart:

| Ultracite rule | Luau rule |
| --- | --- |
| `complexity` 15 | `selene` rule `high_cyclomatic_complexity` 15 |
| `max-lines` 500 | 500 code lines for each Luau file in `scripts/check-luau.sh`, with no list of exceptions. A code line is not blank and does not start with `--`. |
| Each variable is used, no local hides a variable of the same name, and no block is empty | `selene` rules `unused_variable`, `shadowing`, `empty_if` and `empty_loop` |
| No global | `selene` rules `global_usage` and `unscoped_variables` |
| The type check of `vp check` | `luau-lsp analyze` with `types/tern.d.luau` (downloaded from Tern `v1.0.0`), and each lint of luau-lsp as an error: `.luaurc` sets `"*": true` and `lintErrors` |

`selene.toml` holds the `selene` rules, and `tern.yml` gives `selene` the `tern` global. No Luau tool has a cognitive-complexity rule. StyLua formats the Luau files with the settings of `stylua.toml`: `vp run fmt:luau` formats each file.

The Luau tests are `test/luau/*.test.luau`. They run with Lune and the fake `tern` of `test/luau/stub.luau`, so they need no Tern. Each call of `Stub.load` loads `window.luau` or `host.luau` in a new VM: `test/luau/stub_load.luau` gives each file a `require` that works as the one of Tern. A helper of one test file stays in that file ([ADR-0005](docs/adr/0005-luau-test-helpers-stay-per-file.md)).

## Docs

`vp run lint:prose` checks each Markdown and TypeScript file with vale. Write short sentences in the active voice. Use the terms of `docs/GLOSSARY.md`, and not a term of an `_Avoid_` line.

A change to the arguments, output, error codes or order of steps of a command updates `skills/tern-worktrees/SKILL.md` and each page of `docs/` that states the behavior, in the same commit. `CODING_STANDARDS.md` holds the rules that review checks and no linter does.

An ADR is a file `docs/adr/<number>-<title>.md`, with the heading `# ADR-<number>: <decision>`, the line `Status: Accepted` and the sections `## Decision`, `## Why` and `## Reopen when`. When a new ADR replaces an ADR, the replaced ADR gets the line `Status: Superseded by ADR-<number>`.

CI publishes `docs/` to the wiki of the repository.

## Releases

The [releases section](docs/README.md#releases) of the design page tells how to make a release and a hotfix.
