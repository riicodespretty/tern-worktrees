--!strict
-- The types that more than one module of the window half names: the CLI answers, the worktree index and the sessions.

export type CliError = { code: string, message: string, [string]: any }
export type CliCb<T> = (result: T, err: CliError?, cx: WindowCx) -> ()
export type PullRequest = { number: number, title: string, branch: string }
export type BranchWorktree = { branch: string?, path: string, main: boolean? }
export type BranchesResult = {
	name: string,
	default: string,
	branches: { string },
	prs: { PullRequest },
	prsFailed: boolean?,
	worktrees: { BranchWorktree },
	warnings: { string },
}
export type SetupLine = { line: string, typed: boolean }
export type CreateResult = {
	branch: string,
	carried: { string },
	kind: ("linked" | "checkout")?,
	owner: "tern" | "omp" | "main",
	path: string,
	repo: string,
	setup: SetupLine?,
	status: string,
	warnings: { string },
}
export type GithubRepo = { nameWithOwner: string, description: string? }
export type ReposResult = { owners: { string }, repos: { GithubRepo } }
export type ResolvedDir = { dir: string, root: string?, name: string?, origin: string? }
export type ResolveResult = { repos: { ResolvedDir } }
export type RemoveResult = {
	removed: string,
	repo: string,
	branch: string?,
	branchDeleted: boolean?,
	branchKept: ("policy" | "not_merged" | "not_deleted")?,
	warnings: { string },
}
export type ListResult = { root: string, checkoutRoot: string?, worktrees: { any } }
export type RootResult = { root: string }
export type ConfigResult = { teardown: string }
export type SetupResult = {
	links: { { path: string, target: string, action: "created" | "kept" | "replaced" } },
	oldSkillLink: { path: string, target: string, action: "kept" | "removed" }?,
}
-- An entry from an earlier version has no `kind`: it is a linked worktree.
export type IndexEntry = {
	main: string,
	branch: string?,
	changed: number,
	owner: "tern" | "omp",
	kind: ("linked" | "checkout")?,
}
export type SessionIndex = {
	byId: { [number]: SessionInfo },
	byTab: { [number]: SessionInfo },
	current: SessionInfo?,
}
export type Repo = { root: string, name: string, origin: string? }
-- The repositories of a session: `first`, the root of the first pane, in pane order, of its tabs; `shown`, the root
-- of each pane in its tabs; and `main`, the root of each pane in its tabs that is in the main checkout of that root.
export type SessionRepos = { first: string, shown: { [string]: boolean }, main: { [string]: boolean } }

-- Where the branch of a create is checked out before the create: nowhere (`new`), in a worktree (`worktree`) or in
-- the main checkout (`main`).
export type Checkout = "new" | "worktree" | "main"

-- The kind of a create: a `Checkout`, or `relocate` after the user picks Relocate on a `worktree_exists_elsewhere`
-- error. The kind selects the progress toast. `relocate` also adds `--relocate` to the argv.
export type CreateKind = Checkout | "relocate"

return {}
