# Worktree variables

A shell that starts in a worktree in the worktree root or in a managed checkout, or in a folder of one, gets three environment variables: `TERN_WT_PATH`, the path of the worktree, `TERN_WT_MAIN`, the path of its main checkout, and `TERN_WT_BRANCH`, its branch. This holds for a managed worktree and for an omp-owned worktree. A shell in a worktree with a detached `HEAD` gets no `TERN_WT_BRANCH`, and a shell in a different folder gets none of them.

The values come from the last refresh of the plugin's list of worktrees, `tern-wt list --all`. The refresh runs at these times:

- A Tern window starts.
- A pane moves into, opens in, or gets focus in a folder of the worktree root or of the checkout root that is not on the list, for example a tab from `tern-wt create` in a shell, or a tab of a different Tern window. After the refresh, a close of that tab opens the teardown picker when its folder is in a managed worktree.
- A shell command ends, an agent ends its turn, or a pane gets focus, in a worktree on the list.

A refresh from a pane or a shell command runs at most one time in 2 seconds. When the plugin makes or tears down a worktree, the list changes at once. A shell keeps the variables that it started with, so after a branch switch a new shell gets the new branch after the next refresh.
