import type { Config } from "@/config/config.ts";
import type {
  WorktreeKind,
  WorktreeOwner,
  WorktreeRoot,
} from "@/config/paths/paths.ts";
import type { Origin } from "@/github/github.ts";
import type { CreatedIssue, IssueSource } from "@/github/issue.ts";
import type { OvnfsCheckout } from "@/ovnfs/ovnfs.ts";

/** How `create` got the worktree. */
export type CreateStatus = "created" | "relocated" | "reused";

/** Who owns the worktree that `create` gives: `tern` or `omp` as {@link worktreeOwner} says, or `main` for the main checkout. */
export type Owner = Exclude<WorktreeOwner, null> | "main";

/** The Tern tab that shows the worktree. */
export interface CreatedTab {
  block: number;
  opened: boolean;
  session: string;
}

/**
 * The output of `create`. `carried` lists the ignored files that a relocation copied into the rebuilt worktree, and is empty otherwise.
 * `issue` is set for `--issue` with an issue reference.
 * `kind` is `linked` for a linked worktree, `checkout` for a checkout, and null for the main checkout.
 * `owner` is `tern` for a tern-managed worktree, `omp` for an omp-owned one and `main` for the main checkout.
 * `setup` holds the setup commands of a new worktree as one `line`. `typed` is true when `create` typed the line into the tab that it opened. `setup` is null for a reused or relocated worktree, and for a repository without setup commands.
 */
export interface CreateResult {
  branch: string;
  carried: string[];
  issue?: CreatedIssue;
  kind: WorktreeKind | null;
  owner: Owner;
  path: string;
  repo: string;
  setup: { line: string; typed: boolean } | null;
  status: CreateStatus;
  tab: CreatedTab | null;
  warnings: string[];
}

/**
 * `clone` is the omp binary when omp clone mode makes the worktrees, else null. `ovnfs` is the ovnfs binary when ovnfs makes the worktrees, else null.
 * `checkouts` lists each checkout of `ovnfs ls` when ovnfs makes the worktrees, else none.
 */
export interface Context {
  checkouts: OvnfsCheckout[];
  clone: string | null;
  config: Config;
  fetchWarning: string | null;
  origin: Origin;
  ovnfs: string | null;
  repoName: string;
  root: string;
  warnings: string[];
  wtRoot: WorktreeRoot;
}

/** `ompPrBranch` is `pr-<n>`, the branch of the omp checkout of a same-repository pull request, else null. `isNew` is true for `--new`. */
export interface Target {
  branch: string;
  forkPr: string | null;
  isNew: boolean;
  ompPrBranch: string | null;
  path: string;
  pr: string | null;
}

/** `owner` is the {@link worktreeOwner} of `path`, or `main` for the main checkout. `carried` lists the hard-to-rebuild files that a rebuilt relocation copied into the worktree, and is empty otherwise. `kind` is as in {@link CreateResult}. */
export interface Placed {
  branch: string;
  carried: string[];
  kind: WorktreeKind | null;
  owner: Owner;
  path: string;
  status: CreateStatus;
}

/** How to add a worktree: at `start`, detached or on `newBranch` when it is set, with `origin/<newBranch>` as upstream when `track` is true. */
export interface AddSpec {
  detach: boolean;
  newBranch: string | null;
  start: string;
  track: boolean;
}

/** What `create` starts from: a branch, with `isNew` true for `--new`, a pull request number, or an issue. */
export type Source =
  | { branch: string; isNew: boolean }
  | { pr: string }
  | IssueSource;
