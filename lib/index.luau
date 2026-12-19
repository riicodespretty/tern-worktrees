--!strict
-- The worktree index in kv, the managed worktrees of each tab, and the `list --all` refresh.

local Types = require("./types")
local State = require("./state")
local Cli = require("./cli")

local flush = State.flush
local is_under = State.is_under
local learn_checkout_root = State.learn_checkout_root
local learn_root = State.learn_root
local managed = State.managed
local cli = Cli.cli
local in_flight = Cli.in_flight

type IndexEntry = Types.IndexEntry
type ListResult = Types.ListResult

local INDEX_KEY = "worktreeIndex"
local INDEX_GAP_MS = 2000

-- The index stored in kv, or `fallback` when kv holds none or its read raises.
local function stored_index(fallback: { [string]: IndexEntry? }): { [string]: IndexEntry? }
	local ok, stored = pcall(tern.kv.get, INDEX_KEY)
	return if ok and type(stored) == "table" then stored else fallback
end

-- The worktree index: each worktree in the worktree root and each managed checkout by path, with its main checkout,
-- branch, number of changed files, owner and type. The host half reads it from kv to give the worktree variables to a
-- new shell.
local worktreeIndex = stored_index({})
-- The time when this window last set or deleted each entry. A `list --all` answer keeps the value of this window
-- for each entry that changed at or after the time that the `list --all` started.
local changedAt: { [string]: number } = {}
local listing: number? = nil
local listAgain = false
local refreshPending = false
local listStartedAt: number? = nil

-- Whether `a` and `b` differ in what the worktree segment and the worktree widget show: a worktree, its branch or its
-- number of changed files.
local function labels_differ(a: { [string]: IndexEntry? }, b: { [string]: IndexEntry? }): boolean
	for path, entry in pairs(a) do
		local otherEntry = b[path]
		if
			entry ~= nil
			and (otherEntry == nil or entry.branch ~= otherEntry.branch or entry.changed ~= otherEntry.changed)
		then
			return true
		end
	end
	for path in pairs(b) do
		if a[path] == nil then
			return true
		end
	end
	return false
end

-- Writes `nextIndex` as the worktree index, and redraws the worktree segment and the worktree widget when what they
-- show changes.
local function write_index(nextIndex: { [string]: IndexEntry? })
	local before = worktreeIndex
	worktreeIndex = nextIndex
	pcall(tern.kv.set, INDEX_KEY, worktreeIndex)
	if labels_differ(before, worktreeIndex) then
		tern.chrome.refresh()
	end
end

-- Sets or deletes one entry. It reads kv again and changes only the entry of `path`.
local function set_entry(path: string, entry: IndexEntry?)
	local merged = table.clone(stored_index(worktreeIndex))
	merged[path] = entry
	changedAt[path] = tern.now()
	write_index(merged)
end

-- The worktree index entry of `cwd` and its path: the longest index path that is `cwd`, with a leading `~` expanded,
-- or a parent folder of it.
local function index_lookup(cwd: string?): (string?, IndexEntry?)
	local found: string? = nil
	for path in pairs(worktreeIndex) do
		if is_under(cwd, path) and (found == nil or #path > #found) then
			found = path
		end
	end
	return found, if found ~= nil then worktreeIndex[found] else nil
end

-- The path of the managed worktree of `cwd`: the index path of `cwd` when its entry has owner `tern`.
local function managed_worktree(cwd: string?): string?
	local path, entry = index_lookup(cwd)
	return if entry ~= nil and entry.owner == "tern" then path else nil
end

-- The type of a worktree from the `kind` of a CLI answer: `checkout`, else `linked`.
local function worktree_kind(kind: any): "linked" | "checkout"
	return if kind == "checkout" then "checkout" else "linked"
end

-- Whether the index entry of `path` is a checkout.
local function is_checkout(path: string): boolean
	local entry = worktreeIndex[path]
	return entry ~= nil and entry.kind == "checkout"
end

-- Whether `cwd` is in the worktree root or in the checkout root.
local function in_roots(cwd: string?): boolean
	local root, checkoutRoot = State.root, State.checkoutRoot
	return (root ~= nil and is_under(cwd, root)) or (checkoutRoot ~= nil and is_under(cwd, checkoutRoot))
end

-- Whether `cwd` is in the worktree root or the checkout root but in no worktree of the index: a worktree that a
-- `list --all` can add.
local function unknown_worktree_dir(cwd: string?): boolean
	return in_roots(cwd) and index_lookup(cwd) == nil
end

-- Returns the managed worktrees of each tab in `panes`, with no duplicates. A tab that has panes but no managed
-- worktree maps to an empty list.
local function managed_by_tab(panes: { PaneInfo }): { [number]: { string } }
	local found: { [number]: { string } } = {}
	for _, pane in ipairs(panes) do
		local tab = pane.tab
		if tab ~= nil then
			local paths = found[tab] or {}
			found[tab] = paths
			local path = managed_worktree(pane.cwd)
			if path ~= nil and table.find(paths, path) == nil then
				table.insert(paths, path)
			end
		end
	end
	return found
end

-- Writes the managed worktrees of each tab with panes into `managed`, from the worktree index in memory.
local function rebuild_managed(panes: { PaneInfo })
	for tab, paths in pairs(managed_by_tab(panes)) do
		if #paths > 0 then
			managed[tab] = paths
		else
			managed[tab] = nil
		end
	end
end

-- Shows the queued errors, then writes the managed worktrees of each tab of the session of `cx` into `managed`.
local function refresh_managed(cx: WindowCx)
	flush(cx)
	rebuild_managed(cx.session:panes())
end

local function apply_list(res: ListResult, startedAt: number)
	learn_root(res.root)
	learn_checkout_root(res.checkoutRoot)
	local fresh: { [string]: IndexEntry? } = {}
	for _, w in ipairs(res.worktrees or {}) do
		if type(w.path) == "string" and type(w.repo) == "string" then
			fresh[w.path] = {
				main = w.repo,
				branch = if type(w.branch) == "string" then w.branch else nil,
				changed = if type(w.changed) == "number" then w.changed else 0,
				owner = if w.owner == "tern" then "tern" else "omp",
				kind = worktree_kind(w.kind),
			}
		end
	end
	for path, at in pairs(changedAt) do
		if at >= startedAt then
			fresh[path] = worktreeIndex[path]
		else
			changedAt[path] = nil
		end
	end
	write_index(fresh)
end

local refresh_index: () -> ()

-- Runs `list --all`, and writes the worktree index and the worktree root from its answer. When a later `list_all`
-- starts before the answer comes, this call drops the answer.
local function list_all()
	local startedAt = tern.now()
	listing = startedAt
	listStartedAt = startedAt
	cli({ "list", "--all" }, function(res: ListResult, err, cx2)
		if listing ~= startedAt then
			return
		end
		listing = nil
		if err == nil then
			apply_list(res, startedAt)
			refresh_managed(cx2)
		end
		if listAgain then
			listAgain = false
			refresh_index()
		end
	end)
end

-- Refreshes the worktree index: at most one `list --all` at a time, and at most one each INDEX_GAP_MS. A refresh
-- request inside that gap runs one time, at the end of the gap. A `list --all` with no answer after the timeout of
-- `cli` is lost: the next refresh starts a new one, and the answer of the lost one is dropped.
refresh_index = function()
	if in_flight(listing) then
		listAgain = true
		return
	end
	if refreshPending then
		return
	end
	local waitMs = if listStartedAt == nil then 0 else listStartedAt + INDEX_GAP_MS - tern.now()
	if waitMs > 0 then
		refreshPending = true
		tern.timer(waitMs, function()
			refreshPending = false
			refresh_index()
		end)
		return
	end
	list_all()
end

-- The worktree index entry of `path`, or nil when the index has none.
local function entry_of(path: string): IndexEntry?
	return worktreeIndex[path]
end

return {
	entry = entry_of,
	in_roots = in_roots,
	index_lookup = index_lookup,
	is_checkout = is_checkout,
	list_all = list_all,
	managed_by_tab = managed_by_tab,
	rebuild_managed = rebuild_managed,
	refresh_index = refresh_index,
	refresh_managed = refresh_managed,
	set_entry = set_entry,
	unknown_worktree_dir = unknown_worktree_dir,
	worktree_kind = worktree_kind,
}
