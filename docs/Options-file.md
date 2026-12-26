# Options file

The options file is `config.json` in the first of these folders:

1. `$TERN_PLUGIN_DATA`, when you set it.
2. `$TERN_CONFIG_DIR/plugin-data/tern-worktrees`, when you set `TERN_CONFIG_DIR`.
3. `~/Library/Application Support/Tern/plugin-data/tern-worktrees` on macOS, and `${XDG_STATE_HOME:-~/.local/state}/tern/plugin-data/tern-worktrees` on other systems.

## Keys

A key in the file overrides its default. `tern-wt config` prints the file with every default filled in.

| Key | Default | Value |
| --- | --- | --- |
| `checkout` | `"auto"` | `"auto"` creates every new managed worktree as an ovnfs checkout when the `ovnfs` binary is found. `"linked"` creates linked worktrees, and no command starts an ovnfs process. A checkout that you created before you set `"linked"` stays on disk, but `tern-wt` does not reuse, list or tear it down until you set `"auto"` again. |
| `teardown` | `"worktree+merged-branch"` | The teardown policy. `"worktree"` keeps the branch. `"worktree+merged-branch"` deletes the branch when it is merged. `"worktree+branch"` deletes the branch. |
| `pool` | `true` | Keeps one ready linked worktree per repository in `<worktree root>/.pool`, so the next `create` moves that worktree instead of copying every file. This uses disk space for one extra copy of the files of each repository. `false` turns it off. |
| `cloneRoot` | `"~/Developer"` | The clone root, an absolute path or a path that starts with `~`. `tern-wt` clones a GitHub repository to `<cloneRoot>/<owner>/<name>`. |
| `hotkeys.new` | `["cmd+shift+w"]` | The Tern key chords that open the branch picker. A change applies after `tern plugin reload`. |
| `issueBranch.fixLabels` | `["bug", "fix", "regression", "hotfix"]` | An issue with one of these labels gets a branch with the `fix/` prefix. Label matching ignores case. With `[]`, only issues of type `Bug` get `fix/`. |
| `setup` | `{}` | A map from the name with owner of a repository to its setup commands, a list of shell commands without line breaks. Name matching ignores case. An empty list runs nothing. |
| `rebuildable` | `{}` | A map from the name with owner of a repository to a list of additional path segments of its ignored build, install or tool output. A segment cannot be empty, contain `/`, or be `.` or `..`. Name matching ignores case. |

## Merged branches

A branch is merged when it is an ancestor of `origin/<default>`, or when its tip is the head commit of a merged pull request or an ancestor of that commit. For a checkout, the merge check uses the HEAD commit of the checkout and fetches in the checkout, not in the main checkout.

## Setup commands

For a new worktree only, `tern-wt` types the setup commands of its repository into the new worktree tab as one line, with `&&` between them. `tern-wt` waits at most 30 s for the shell prompt of the tab. The commands do not run in these cases:

- The tab was already open.
- No tab opens.
- The tab does not have a new shell.
- The prompt does not appear.

A toast or a `create` warning then explains why.

## Build, install and tool output

An ignored file is build, install or tool output when a part of its path is `node_modules`, `dist`, `build`, `coverage`, `.DS_Store`, `.cache`, `.next`, `.nuxt`, `.output`, `.turbo`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__`, `.venv` or a segment of `rebuildable`, or when its name ends with `.tsbuildinfo`. Teardown deletes such a file with the worktree. When Relocate has to recreate the worktree, it does not copy such a file. A broad segment, for example `src`, makes teardown delete every ignored file in that folder, even `src/secret.pem`.

## Repository names

`tern-wt` matches the names in `setup` and `rebuildable` to the name with owner in the GitHub URL of the repository's `origin`. For a repository without a GitHub `origin`, `tern-wt` does not run setup commands and uses only the built-in list.

## Example

```json
{
  "checkout": "linked",
  "teardown": "worktree",
  "cloneRoot": "~/src",
  "hotkeys": { "new": ["cmd+shift+w", "ctrl+b>w"] },
  "setup": { "virtusize/aoyama": ["npm ci", "npm run build"] },
  "rebuildable": { "virtusize/aoyama": ["test-results"] }
}
```

## Invalid options file

If the file is invalid, or contains an unknown key or an incorrect value, every `tern-wt` command fails with `config_invalid` and the message `<file>: <key>: <reason>`.

## The hotkey does not open the picker

When `cmd+shift+w` does not open the picker, a Tern key preset or another plugin has already bound the chord. To fix this, add the binding to the Tern `settings.json`: `{ "keybinds": { "cmd+shift+w": "plugin.tern-worktrees.new" } }`.
