# ADR-0002: No shared Luau module for the host and the window

Status: Superseded by ADR-0016

## Decision

`host.luau` and `window.luau` each keep their own copy of a rule that the two need, for example the worktree index lookup. The window also keeps its copy of the `hotkeys.new` default. A test guards each copy.

## Why

Tern 0.9.40 gives plugins `require`. It loads a file relative to the file that calls it, and only from the plugin folder, so the host and the window could load one module file, each in its own virtual machine. The copies stay: the index lookup copy is short, and `test/luau/lookup.test.luau` runs one case table through the two copies. A module file is one more file for the fake Tern, which loads `window.luau` and `host.luau` with `luau.load` (`test/luau/stub.luau`). A module in a folder below the top folder, for example `lib/index.luau`, is also one more folder for `scripts/check-luau.sh`, which checks only the `*.luau` files at the top folder. The window reads `hotkeys.new` when it loads, so it cannot wait for an answer of the CLI (#54, C5 spec §2). A drift test guards the `hotkeys.new` copy. New Luau code is a local section of the file that it serves, not a new module file.

## Reopen when

- A third rule needs a copy in the host and the window, or one change of behavior makes a person edit the two copies of the index lookup.
- The window can read the hotkey default from the CLI before it registers the hotkey.
