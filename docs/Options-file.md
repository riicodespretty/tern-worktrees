# Options file

The options file is `config.json` in the first of these folders:

1. `$TERN_PLUGIN_DATA`, when you set it.
2. `$TERN_CONFIG_DIR/plugin-data/tern-worktrees`, when you set `TERN_CONFIG_DIR`.
3. `~/Library/Application Support/Tern/plugin-data/tern-worktrees` on macOS, and `${XDG_STATE_HOME:-~/.local/state}/tern/plugin-data/tern-worktrees` on other systems.

Each key in the file replaces its default. `tern-wt config` prints the file with each default filled in.

| Key | Default | Value |
| --- | --- | --- |
| `checkout` | `"auto"` | `"auto"` makes each new managed worktree an ovnfs checkout when the `ovnfs` binary is found. `"linked"` makes linked worktrees, and each command then starts no ovnfs process. A checkout made before then stays on disk, but `tern-wt` does not reuse, list or tear it down until you set `"auto"` again. |
| `teardown` | `"worktree+merged-branch"` | The teardown policy. `"worktree"` keeps the branch. `"worktree+merged-branch"` deletes the branch when it is merged. `"worktree+branch"` deletes the branch. |
| `pool` | `true` | Keeps one ready linked worktree of each repository in `<worktree root>/.pool`, so the next `create` moves it and does not copy each file. It costs one more copy of the files of each repository on disk. `false` turns it off. |
| `cloneRoot` | `"~/Developer"` | The clone root, an absolute path or a path that starts with `~`. `tern-wt` clones a GitHub repository to `<cloneRoot>/<owner>/<name>`. |
| `hotkeys.new` | `["cmd+shift+w"]` | The Tern key chords that open the branch picker. A change applies after `tern plugin reload`. |
| `issueBranch.fixLabels` | `["bug", "fix", "regression", "hotfix"]` | The labels that give an issue branch the `fix/` prefix. Uppercase and lowercase letters are the same. With `[]`, only the issue type `Bug` gives `fix/`. |
| `setup` | `{}` | The setup commands of each repository: its name with owner maps to a list of shell commands without line breaks. Uppercase and lowercase letters in the name are the same. An empty list runs nothing. |
| `rebuildable` | `{}` | More path segments of ignored build, install or tool output for each repository: its name with owner maps to a list of segments. A segment is not empty, has no `/`, and is not `.` or `..`. Uppercase and lowercase letters in the name are the same. |

A branch is merged when it is an ancestor of `origin/<default>`, or when its tip is the head commit of a merged pull request or an ancestor of that commit. For a checkout, the merge check uses the HEAD commit of the checkout and fetches in the checkout, not in the main checkout.

For a new worktree only, `tern-wt` types the setup commands of its repository into the new worktree tab as one line, with `&&` between them. `tern-wt` waits a maximum of 30 s for the shell prompt of the tab. The commands do not run when the tab was open before, when no tab opens, when the tab holds no new shell, or when no prompt shows. A toast or a `create` warning then tells why.

An ignored file is build, install or tool output when a part of its path is `node_modules`, `dist`, `build`, `coverage`, `.DS_Store`, `.cache`, `.next`, `.nuxt`, `.output`, `.turbo`, `.pytest_cache`, `.ruff_cache`, `.mypy_cache`, `__pycache__`, `.venv` or a segment of `rebuildable`, or when its name ends with `.tsbuildinfo`. Such a file goes with the worktree at teardown, and Relocate does not carry it. A broad segment, for example `src`, makes teardown delete each ignored file below it, also `src/secret.pem`.

`setup` and `rebuildable` find a repository by the name with owner of the GitHub URL of its `origin`. A repository without a GitHub `origin` gets no setup commands and only the built-in list.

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

An invalid file, an unknown key or an incorrect value makes each `tern-wt` command fail with `config_invalid`, with the message `<file>: <key>: <reason>`. When `cmd+shift+w` opens no picker, a Tern key preset or a different plugin bound the chord first. Add the binding to the Tern `settings.json`: `{ "keybinds": { "cmd+shift+w": "plugin.tern-worktrees.new" } }`.
