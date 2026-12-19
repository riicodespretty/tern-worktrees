# Coding standards

Review reads this file. Each rule here is a judgment call that no linter makes. The lint, format and test gates in `AGENTS.md` cover the mechanical rules.

## One implementation

- The CLI in `src/` is the one implementation of each git, gh and path rule. The window half (`window.luau` and its modules in `lib/`) and `host.luau` call the CLI for paths, defaults and checks. A Luau copy of a CLI rule (the worktree root, the defaults of the options file, a path test) is a defect, because the two copies drift.
- Three Luau copies stay, each with a test that fails when the copies drift. The window half reads `hotkeys.new` of the options file at load, before a CLI answer can come, so `DEFAULT_KEYS` in `lib/hotkeys.luau` copies the default of `src/config/config.ts`: `src/commands/config/test/config-command.test.ts` compares the two. `POLICY` and `CHECKOUT_POLICY` in `lib/teardown.luau` hold the text of each teardown policy, for a linked worktree and for a checkout. Their keys are the values of `TEARDOWNS` in `src/config/config.ts`, and `src/commands/config/test/config-command.test.ts` compares the keys of each table to `TEARDOWNS`. `host.luau` and the window half run in different virtual machines, and each keeps its own copy of the worktree index lookup, the window copy in `lib/index.luau` (ADR-0016): `test/luau/lookup.test.luau` runs one case table through the two copies.
- Each command has a folder `src/commands/<name>/`, and its module `<name>.ts` exports `run` and no other function. The other modules of that folder hold the types and steps of the command. A helper that two commands share goes in a domain folder of `src/`, for example `src/git/` or `src/config/`.

## Contracts that meet

- A list command shows each value that its action command accepts. For example, each branch that `create --branch` accepts is in the output of `branches`. Also check the second visit of the user: the branch from the last run, or the worktree kept after a teardown.
- A change to the arguments, output, error codes or order of steps of a command updates `skills/tern-worktrees/SKILL.md` and each page of `docs/` that states the changed behavior in the same commit. Each claim in those files and in `docs/` agrees with the code. Read the code line before you write the claim.
- Prose uses the terms in `docs/GLOSSARY.md`. A term on an `_Avoid_` line is a defect in docs, in doc comments and in the skill. An identifier that a contract fixes, for example `config_invalid`, keeps its name.

## Tests that guard

- A guard that stops a side effect has a test that proves the side effect does not run on bad input. Inject the seam, record the calls, and assert that it records none. A test that passes only because a subsequent step fails for a different cause does not count.
- Each machine location that the code reads (a home path, an environment variable, the Tern socket, the plugin data folder) has a test override in `test/sandbox.test-utils.ts`, and the `test.mutation` script in `package.json` points it at a temp folder. A new location adds the two in the same commit, so no test and no mutant writes to the real machine.
