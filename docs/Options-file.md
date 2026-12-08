# Options file

The options file is `config.json` in the first of these folders:

1. `$TERN_PLUGIN_DATA`, when you set it.
2. `$TERN_CONFIG_DIR/plugin-data/tern-worktrees`, when you set `TERN_CONFIG_DIR`.
3. `~/Library/Application Support/Tern/plugin-data/tern-worktrees` on macOS, and `${XDG_STATE_HOME:-~/.local/state}/tern/plugin-data/tern-worktrees` on other systems.

Each key in the file replaces its default:

| Key                     | Default                                  | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `checkout`              | `"auto"`                                 | `"auto"` makes each new managed worktree an ovnfs checkout when the `ovnfs` binary is found. `"linked"` makes linked worktrees, and each command then starts no ovnfs process.                                                                                                                                                                                                                                                                                                       |
| `teardown`              | `"worktree+merged-branch"`               | The teardown policy. `"worktree"` keeps the branch. `"worktree+merged-branch"` deletes the branch when it is merged. `"worktree+branch"` deletes the branch.                                                                                                                                                                                                                                                                                                                         |
| `cloneRoot`             | `"~/Developer"`                          | The clone root, an absolute path or a path that starts with `~`. `tern-wt` clones a GitHub repository to `<cloneRoot>/<owner>/<name>`.                                                                                                                                                                                                                                                                                                                                               |
| `hotkeys.new`           | `["cmd+shift+w"]`                        | The Tern key chords that open the branch picker. A change applies after `tern plugin reload`.                                                                                                                                                                                                                                                                                                                                                                                        |
| `issueBranch.fixLabels` | `["bug", "fix", "regression", "hotfix"]` | The labels that give an issue branch the `fix/` prefix. Uppercase and lowercase letters are the same.                                                                                                                                                                                                                                                                                                                                                                                |
| `setup`                 | `{}`                                     | The setup commands of each repository: its name with owner maps to a list of shell commands without line breaks. Uppercase and lowercase letters in the name are the same. An empty list runs nothing.                                                                                                                                                                                                                                                                               |
| `rebuildable`           | `{}`                                     | More path segments of ignored build, install or tool output for each repository: its name with owner maps to a list of segments. An ignored file with one of them in its path goes with the worktree at teardown, and Relocate does not carry it. A broad segment, for example `src`, makes teardown delete each ignored file below it, also `src/secret.pem`. A segment is not empty, has no `/`, and is not `.` or `..`. Uppercase and lowercase letters in the name are the same. |

A branch is merged when it is an ancestor of `origin/<default>`, or when its tip is the head commit of a merged pull request or an ancestor of that commit. For a checkout, the merge check uses the HEAD commit of the checkout and fetches in the checkout, not in the main checkout.

For a new worktree only, `tern-wt` types the commands of its repository into the new worktree tab as one line, with `&&` between them. The name with owner comes from the GitHub URL of `origin`, so a repository without a GitHub `origin` gets no setup commands. `tern-wt` waits a maximum of 30 s for the shell prompt of the tab before it types the line. The commands do not run in these cases: the tab was open before, no tab opens, the tab holds no new shell, or no prompt shows. A toast or a `create` warning shows why.

`tern-wt` picks the `rebuildable` segments of a repository by the same GitHub URL, so a repository without a GitHub `origin` gets only the built-in list.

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

An invalid file, an unknown key or an incorrect value makes each `tern-wt` command fail with `config_invalid`.

## Bind `cmd+shift+w` in Tern settings

A Tern key preset or a different plugin can bind the chord first. When `cmd+shift+w` opens no picker, add the binding to the Tern `settings.json`:

```json
{
  "keybinds": { "cmd+shift+w": "plugin.tern-worktrees.new" }
}
```
