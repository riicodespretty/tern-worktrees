# Worktree variables

A shell gets three environment variables when it starts in a worktree in the worktree root, in a managed checkout, or in a subfolder of either:

- `TERN_WT_PATH`: the path of the worktree.
- `TERN_WT_MAIN`: the path of its main checkout.
- `TERN_WT_BRANCH`: its branch. A shell in a worktree with a detached `HEAD` does not get this variable.

This applies to managed worktrees and to omp-owned worktrees. A shell that starts in any other folder does not get these variables.

The values come from the last refresh of the plugin's list of worktrees, `tern-wt list --all`. The refresh runs at these times:

- A Tern window starts.
- A pane moves into, opens in, or is focused in a folder of the worktree root or of the checkout root that is not on the list, for example a tab from `tern-wt create` in a shell, or a tab of another Tern window. After the refresh, closing that tab opens the teardown picker when its folder is in a managed worktree.
- A shell command ends, an agent ends its turn, or a pane is focused, in a worktree on the list.

A refresh from a pane or a shell command runs at most once every 2 seconds. When the plugin creates or tears down a worktree, the list changes immediately. A shell keeps the variables that it started with. After a branch switch, only a shell that starts after the next refresh gets the new branch.
