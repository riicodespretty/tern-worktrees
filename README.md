# tern-worktrees

Git worktrees as [Tern](https://docs.stencil.so/tern) tabs, in three parts:

- The `tern-worktrees` Tern plugin. `cmd+shift+w` (W for worktree) opens the branch picker, and the branch you pick opens as a worktree tab. The command palette also lists the branches and pull requests of the current repository as worktree rows. When you close a worktree tab, a Tern picker offers to keep the worktree or tear it down.
- The `tern-wt` CLI, the one implementation of each git and GitHub step. The plugin runs it, and agents run it directly.
- The `tern-worktrees` agent skill, linked at `~/.agents/skills/tern-worktrees` where omp finds it, the contract that agents follow.

A managed worktree is a linked git worktree or an ovnfs checkout. Each linked worktree lives in the worktree root, at `<root>/<repo>/<slug>`. The slug is the branch name with each `/` changed to `-`. The worktree root is `$TERN_WT_HOME/worktrees` when you set `TERN_WT_HOME`, else the omp worktree root when omp is installed, else `~/.tern-wt/worktrees`. When ovnfs is installed and the options file does not set `checkout` to `linked`, `create` makes each new managed worktree an ovnfs checkout named `<repo>-<slug>` in the ovnfs mount folder, for example `~/checkouts`. See [Work with omp and ovnfs](docs/Work-with-omp-and-ovnfs.md).

## Requirements

- Tern 0.9.40 or a newer version. The plugin uses its newer calls with no check, and the manifest cannot state a minimum.
- [bun](https://bun.sh). When Tern starts from the Dock, with no shell `PATH`, `tern-wt` looks for Bun at `~/.vite-plus/bin/bun`, `/opt/homebrew/bin/bun`, `~/.bun/bin/bun`, then the mise shim `~/.local/share/mise/shims/bun`.
- git 2.36 or a newer version.
- [gh](https://cli.github.com) 2.94.0 or a newer version, logged in (`gh auth login`).
- The `tern` binary: `tern-wt` uses `$TERN_BIN`, else `$TERN_EXE`, else the Tern app, else `tern` on `PATH`.
- Optional: omp. It sets the worktree root and clone mode.
- Optional: ovnfs. It makes each new managed worktree a checkout, unless the [options file](docs/Options-file.md) sets `checkout` to `linked`.

## Install

```sh
tern plugin install github.com/riicodespretty/tern-worktrees
```

Each time Tern loads the plugin in a window, the plugin runs `tern-wt setup` from its installed copy: when the window starts, and when `tern plugin install` adds or updates the plugin in an open window. `setup` links `~/.local/bin/tern-wt` to the CLI and `~/.agents/skills/tern-worktrees` to the skill, the two in that copy. When it makes or changes a link, the toast `Linked tern-wt and the tern-worktrees skill` shows. When the links are correct, no toast shows. When a file or a folder that is not a symbolic link is at a link path, `setup` changes nothing, and a `Setup failed: …` toast gives the path. An earlier version linked `~/.omp/agent/skills/tern-worktrees`. When that link is there, a toast names it, and a picker offers `Remove the old skill link` and `Keep it`. Remove deletes the link and keeps the folder it points to. After Keep, the plugin does not ask again. `tern-wt setup --remove-old-skill-link` also removes the link.

Put `~/.local/bin` on your `PATH`, so that your shell and your agents find `tern-wt`.

To update the plugin, run:

```sh
tern plugin install github.com/riicodespretty/tern-worktrees --force
```

To remove the plugin, remove it from Tern, then delete the two links:

```sh
tern plugin remove tern-worktrees
rm ~/.local/bin/tern-wt ~/.agents/skills/tern-worktrees
```

Also delete `~/.omp/agent/skills/tern-worktrees` when an earlier version made it and you kept it. `tern plugin remove` keeps the plugin data folder with the options file.

## Docs

- [Usage](docs/Usage.md): open a worktree tab from the branch picker, the command palette or an issue, relocate a worktree, close a worktree tab, and read the worktree segment and the Worktree widget.
- [Worktree variables](docs/Worktree-variables.md): the environment variables that a shell in a worktree gets.
- [Work with omp and ovnfs](docs/Work-with-omp-and-ovnfs.md): the worktree root and clone mode of omp, and the ovnfs checkouts.
- [Options file](docs/Options-file.md): the keys of `config.json` and the `cmd+shift+w` binding.
- [Command line](docs/Command-line.md): the `tern-wt` commands, the error codes and the Carly exports. The [agent skill](skills/tern-worktrees/SKILL.md) is the full reference.

## Design and glossary

[`docs/`](docs/README.md) holds the design and the glossary. CI publishes it to the [wiki](https://github.com/riicodespretty/tern-worktrees/wiki).

## License

MIT, in [`LICENSE`](LICENSE).
