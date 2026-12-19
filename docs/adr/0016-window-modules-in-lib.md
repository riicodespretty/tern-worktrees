# ADR-0016: The window half is modules in lib/, each of 500 code lines or less

Status: Accepted

## Decision

`window.luau` stays the window entry of `plugin.toml`. It only loads the modules of `lib/` with `require`, sets the 2 hooks, registers the 2 commands and the 2 overrides, starts the 0 ms timer of `setup`, and calls the `install()` of `lib/chrome.luau`, `lib/events.luau` and `lib/exports.luau`. The code of the window half is in the 19 modules of `lib/`, one for each part: `types`, `text`, `state`, `ui`, `cli`, `index`, `hotkeys`, `sessions`, `tab`, `create`, `targets`, `prompts`, `branches`, `repos`, `teardown`, `setup`, `chrome`, `events` and `exports`.

- Each module is `--!strict` and returns a table. A module runs nothing at its top level except to set its own local state. A module that registers something with Tern does it in `install()`.
- Luau has no cyclic `require`. `lib/state.luau` holds the hooks that break the 2 cycles: `window.luau` sets `State.hooks.refresh_branches` to the function of `lib/branches.luau` and `State.hooks.repo_picker` to the function of `lib/repos.luau`. `lib/tab.luau`, `lib/events.luau` and `refresh_dir` call the first, and `show_branch_picker` calls the second.
- A value that 2 modules write is a field of the table of `lib/state.luau`: `root`, `checkoutRoot` and `startCount`. The tables that more than one module reads are fields of that table too.
- Each Luau file of the plugin and of its tests has at most 500 code lines. A code line is not blank and does not start with `--`. `scripts/check-luau.sh` checks each file and has no list of exceptions.
- `host.luau` keeps its own copy of the worktree index lookup, and `test/luau/lookup.test.luau` runs one case table through it and through `lib/index.luau`. The window keeps its copy of the `hotkeys.new` default in `lib/hotkeys.luau`, and `src/commands/config/test/config-command.test.ts` compares it, and the keys of `POLICY` and `CHECKOUT_POLICY` in `lib/teardown.luau`, with `src/config/config.ts`.

Tern 0.9.60 loads a module as fact `R1` of `docs/ovnfs-facts.md` records. `require("./lib/a")` loads `lib/a.luau`, relative to the file that calls it and only from the plugin folder. Each `require` of one module in a VM gives the same table, and a module can use the `tern` global. The load of 20 modules of 177 lines was 12 ms to 28 ms, compiling included. The module bodies ran for less than 0.04 ms, and compiling is native time, which the 50 ms budget of the window load does not count.

## Why

The window half was one file of 2465 lines. The lint limits of the TypeScript code, 500 code lines for a file and complexity 15, apply to the Luau code too, and one file of that size cannot meet them. ADR-0002 named 2 costs of a module file, and the code pays the two:

- The fake Tern loads modules: `test/luau/stub_load.luau` gives each loaded file a `require` that resolves a path relative to that file, runs each module once in a load, and gives it the fake `tern`. Each `Stub.load` is a new VM, as before.
- `scripts/check-luau.sh` checks `lib/`: `luau-lsp analyze` and `selene` read `lib/*.luau`, and the 500-line check reads each Luau file.

The host does not use `lib/`. Its copy of the index lookup is short, and a guard test keeps the 2 copies equal.

## Reopen when

- A load of the window half passes the 50 ms budget.
- `host.luau` needs a module of `lib/`.
