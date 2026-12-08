# Worktree variables

A shell that starts in a worktree in the worktree root, in a managed checkout, or in a folder of one, gets three environment variables. This holds for a managed worktree and for an omp-owned worktree. The variables are:

- `TERN_WT_PATH`: the path of the worktree.
- `TERN_WT_MAIN`: the path of its main checkout.
- `TERN_WT_BRANCH`: its branch. A shell in a worktree with a detached `HEAD` does not get it.

A shell that starts in a folder that is not in the worktree root and not in a managed checkout gets none of them. The values come from the last refresh of the plugin's list of worktrees, `tern-wt list --all`. The refresh runs at these times:

- A Tern window starts.
- A pane moves into a worktree in the root or into a checkout, and that worktree is not on the list.
- A tab or pane opens in a worktree in the root or in a checkout, and that worktree is not on the list. An example is a tab from `tern-wt create` in a shell. After the refresh, a close of that tab opens the teardown picker when the worktree is a managed worktree.
- A pane gets focus in a worktree in the root or in a checkout, and that worktree is not on the list. An example is a tab that a different Tern window opened.
- A shell command ends, an agent ends its turn, or a pane gets focus, in a worktree on the list.

A refresh from a pane or a shell command runs at most one time in 2 seconds. When the plugin makes or tears down a worktree, the list changes immediately. After a branch switch, a new shell gets the new branch after the next refresh. A shell keeps the variables it started with.
