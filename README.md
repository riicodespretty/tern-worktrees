<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <img src="docs/assets/banner-light.svg" alt="tern-worktrees" width="800">
</picture>

Git worktrees as [Tern](https://github.com/stencil-hq/tern) tabs, for you and your agents.

[![Latest release](https://img.shields.io/github/v/release/riicodespretty/tern-worktrees?style=for-the-badge&color=ff7eb6&labelColor=1e1b2e)](https://github.com/riicodespretty/tern-worktrees/releases/latest) [![CI status](https://img.shields.io/github/actions/workflow/status/riicodespretty/tern-worktrees/ci.yml?event=push&label=CI&style=for-the-badge&color=ed81c4&labelColor=1e1b2e)](https://github.com/riicodespretty/tern-worktrees/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/riicodespretty/tern-worktrees?style=for-the-badge&color=dc83d1&labelColor=1e1b2e)](LICENSE) [![Tern 0.9.40+](https://img.shields.io/badge/Tern-0.9.40%2B-ca86df?style=for-the-badge&labelColor=1e1b2e)](https://docs.stencil.so/tern) [![100% coverage · 100% mutation score](https://img.shields.io/badge/100%25%20coverage%20%C2%B7%20100%25%20mutation%20score-b988ec?style=for-the-badge&labelColor=1e1b2e)](stryker.config.json) [![Agent skill included](https://img.shields.io/badge/Agent%20skill%20included-a78bfa?style=for-the-badge&labelColor=1e1b2e)](skills/tern-worktrees/SKILL.md)

[Usage](docs/Usage.md) · [Options file](docs/Options-file.md) · [Worktree variables](docs/Worktree-variables.md) · [omp and ovnfs](docs/Work-with-omp-and-ovnfs.md) · [Agent skill](skills/tern-worktrees/SKILL.md)

</div>

<p align="center">
  <img src="docs/assets/hero.gif" alt="cmd+shift+w opens the branch picker, the user selects a branch, and its worktree opens as a new Tern tab" width="800">
</p>

## ✨ Features

<table>
  <tr>
    <td width="33%" valign="top">🌿 <b>Branch picker</b><br>Press <code>cmd+shift+w</code> to see the branches of a repository and its pull requests that are still open. The one you pick opens as a worktree tab.</td>
    <td width="33%" valign="top">🎫 <b>From an issue</b><br>Select <code>From issue…</code> to turn a GitHub issue into a <code>fix/</code> or <code>feat/</code> branch with its worktree tab.</td>
    <td width="33%" valign="top">⚡ <b>ovnfs checkouts</b><br>With ovnfs installed, each new worktree is a checkout that starts with the ignored files of the main checkout, for example <code>.env</code>. Set <code>checkout</code> to <code>linked</code> in the options file to turn this off.</td>
  </tr>
  <tr>
    <td width="33%" valign="top">🛡️ <b>Teardown that keeps your work</b><br>Close a worktree tab to keep or tear down the worktree, and work to lose, for example an ignored <code>.env</code>, stops the teardown.</td>
    <td width="33%" valign="top">📍 <b>Worktree widget</b><br>Put the worktree widget in the widget bar to see the branch and the number of changed files of the worktree that has the focus.</td>
    <td width="33%" valign="top">🤖 <b>Same CLI for agents</b><br>A worktree that an agent makes with <code>tern-wt create</code> opens as a tab that you see, unless the agent passes <code>--no-tab</code>.</td>
  </tr>
</table>

## 🚀 Quick start

Install Tern 0.9.40, [Bun](https://bun.sh), git 2.36 and [gh](https://cli.github.com) 2.94.0, or a newer version of each. Run `gh auth login` one time. omp and ovnfs are optional.

```sh
tern plugin install github.com/riicodespretty/tern-worktrees
```

1. When Tern loads the plugin, it links `~/.local/bin/tern-wt` and the agent skill. The toast `Linked tern-wt and the tern-worktrees skill` then shows. Put `~/.local/bin` on your `PATH`. Then your shell and your agents find `tern-wt`.
2. In a Tern pane of a git repository, press `cmd+shift+w` to open the branch picker.
3. Select a branch or a pull request and press Enter. Its worktree opens as a tab in the session of the repository.

<details>
<summary>Update or remove the plugin, and where tern-wt finds Bun</summary>

To update the plugin, run:

```sh
tern plugin install github.com/riicodespretty/tern-worktrees --force
```

To remove the plugin, remove it from Tern, then delete the two links:

```sh
tern plugin remove tern-worktrees
rm ~/.local/bin/tern-wt ~/.agents/skills/tern-worktrees
```

An earlier version linked the skill at `~/.omp/agent/skills/tern-worktrees`. When that link is there, the plugin offers to remove it. `tern plugin remove` keeps the plugin data folder with the options file.

Tern that starts from the Dock gets the `PATH` of `launchd`, not the `PATH` of your login shell. When that `PATH` has no `bun`, `bin/tern-wt` looks in the usual install folders of Bun (see the Environment section of the [skill](skills/tern-worktrees/SKILL.md#environment)).

</details>

## 📸 Screenshots

| The branch picker | The worktree widget |
| --- | --- |
| <img src="docs/assets/branch-picker.png" alt="The branch picker with the rows New branch…, From issue…, Other repo… and Refresh list above the branches" width="400"> | <img src="docs/assets/worktree-widget.png" alt="The Tern widget bar with the worktree widget showing feat/checkout-flow · 2" width="400"> |
| **The teardown picker** | **A teardown** |
| <img src="docs/assets/teardown-picker.png" alt="The teardown picker with the items Keep worktree and Tear down" width="400"> | <img src="docs/assets/teardown.gif" alt="A worktree tab closes, the teardown picker opens, and a toast reports the deleted worktree" width="400"> |

## 🤖 For agents

The plugin links the `tern-worktrees` agent skill at `~/.agents/skills/tern-worktrees`, where omp finds it. Agents and the plugin run one `tern-wt` CLI. Each command prints one JSON object, and `tern-wt --help` shows the commands.

```sh
tern-wt create --repo . --branch feat/checkout-flow --no-tab
```

On a machine with no ovnfs and no omp, this command makes a linked worktree in `~/.tern-wt/worktrees` and prints its `path`, `branch`, `status` and the other fields that the skill gives. Without `--no-tab`, `create` also opens the worktree tab. The skill also tells agents which operations need a yes from you first.

## ⚖️ Comparison

|  | tern-worktrees | `git worktree` by hand | A worktree app apart from Tern |
| --- | --- | --- | --- |
| Where a worktree opens | As a tab in the Tern session of its repository | In a folder, where you open a shell yourself | In its own app, apart from the terminal |
| Where you see your worktrees | One: the tabs of Tern | `git worktree list`, apart from the tabs that you open | Two: the list of the app and the tabs of the terminal |
| A worktree that an agent makes | With `tern-wt create`, a tab that you see, unless the agent passes `--no-tab` | A folder with no tab | An entry in the app, with no Tern tab |

## 📚 Docs

- [Usage](docs/Usage.md): the branch picker, the command palette, issues, Relocate, the close of a worktree tab, the worktree segment, the worktree widget and the Carly exports.
- [Options file](docs/Options-file.md), [Worktree variables](docs/Worktree-variables.md) and [Work with omp and ovnfs](docs/Work-with-omp-and-ovnfs.md).
- [Agent skill](skills/tern-worktrees/SKILL.md): each `tern-wt` command, its result fields and its error codes.
- [Contributing](CONTRIBUTING.md), [design](docs/README.md), [decisions](docs/decisions.md), [glossary](docs/GLOSSARY.md) and [changelog](CHANGELOG.md). CI publishes `docs/` to the [wiki](https://github.com/riicodespretty/tern-worktrees/wiki).

## License

MIT, in [`LICENSE`](LICENSE).

<p align="center">Made pretty by <a href="https://github.com/riicodespretty">@riicodespretty</a></p>
