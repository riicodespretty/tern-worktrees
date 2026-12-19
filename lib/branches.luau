--!strict
-- The branches store of each repository root, the branch picker and the worktree rows.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Sessions = require("./sessions")
local Create = require("./create")
local Targets = require("./targets")
local Prompts = require("./prompts")

local basename = Text.basename
local fnv1a = Text.fnv1a
local cwdOfPane = State.cwdOfPane
local known_cwd = State.known_cwd
local resolving = State.resolving
local rootOfDir = State.rootOfDir
local choose = Ui.choose
local toast_error = Ui.toast_error
local cli = Cli.cli
local in_flight = Cli.in_flight
local learn_roots = Sessions.learn_roots
local create = Create.create
local branch_picker_items = Targets.branch_picker_items
local branch_targets = Targets.branch_targets
local same_branch_picker_items = Targets.same_branch_picker_items
local from_issue = Prompts.from_issue
local new_branch = Prompts.new_branch

type BranchesResult = Types.BranchesResult
type CliError = Types.CliError
type ResolveResult = Types.ResolveResult

local function remember_cwd(pane: number, cwd: string?)
	cwdOfPane[pane] = known_cwd(cwd)
end

local function refresh_dir(cx: WindowCx, cwd: string?)
	local dir = known_cwd(cwd)
	if dir == nil then
		return
	end
	local root = rootOfDir[dir]
	if root ~= nil then
		if type(root) == "string" then
			State.hooks.refresh_branches(cx, root)
		end
		return
	end
	if resolving[dir] then
		return
	end
	resolving[dir] = true
	cli({ "resolve", dir }, function(res: ResolveResult, err, cx2)
		resolving[dir] = nil
		if err ~= nil then
			return
		end
		learn_roots(res)
		local found = rootOfDir[dir]
		if type(found) == "string" then
			State.hooks.refresh_branches(cx2, found)
		end
	end)
end

local refresh_branch_picker: (cx: WindowCx, root: string, shown: BranchesResult) -> ()

-- Opens the picker of the branches, pull requests and worktrees of `root` in `res`.
local function show_branch_picker(cx: WindowCx, root: string, res: BranchesResult)
	local repoName = tostring(res.name)
	local defaultBranch = tostring(res.default)
	local targets = branch_targets(res)
	local items = branch_picker_items(defaultBranch, targets)
	choose(
		cx,
		{ placeholder = "Search branches in " .. repoName, icon = "branch", action = "open", items = items },
		function(id, cx2)
			if id == nil then
				return
			end
			if id == "new" then
				new_branch(cx2, root, repoName, defaultBranch)
			elseif id == "from-issue" then
				from_issue(cx2, root)
			elseif id == "other" then
				State.hooks.repo_picker(cx2)
			elseif id == "refresh" then
				refresh_branch_picker(cx2, root, res)
			else
				for _, target in ipairs(targets) do
					if target.pickId == id then
						create(cx2, root, target.createArgs, target.branch, target.checkout)
						break
					end
				end
			end
		end
	)
end

-- Branches store: the `branches` answers of each repository root, which its worktree rows and its branch picker share.

type BranchesRun = { startedAt: number, online: boolean, notify: boolean }
-- The `branches` answers of one repository root. `answer` is the latest answer after `keep_last_prs`, and `online` is
-- true when `answer` holds the pull requests of an online answer. `networkAt` is the start of the last online run.
-- `run` is the run in flight, and a lost run stays there until a request replaces it. `queued` is the one run after
-- `run`. `openFor` is the press that waits for an online answer: a first open with no online answer, or `Refresh list`.
type BranchesStore = {
	answer: BranchesResult?,
	online: boolean,
	networkAt: number?,
	run: BranchesRun?,
	queued: { online: boolean, notify: boolean }?,
	openFor: number?,
}
local storeOfRoot: { [string]: BranchesStore } = {}
-- The ids of the worktree rows in the last `branches` answer of each repository root; `available` shows only these.
local liveRowsOfRoot: { [string]: { [string]: true } } = {}

-- The answer to keep after `res`: an offline answer keeps the pull requests and the default branch of `before`, and an
-- online answer with `prsFailed` keeps the pull requests of `before`.
local function keep_last_prs(before: BranchesResult?, res: BranchesResult, online: boolean): BranchesResult
	if before ~= nil and not online then
		res.prs = before.prs
		res.default = before.default
	elseif before ~= nil and res.prsFailed == true then
		res.prs = before.prs
	end
	return res
end

local function store_of(root: string): BranchesStore
	local existing = storeOfRoot[root]
	if existing ~= nil then
		return existing
	end
	local created: BranchesStore = { online = false }
	storeOfRoot[root] = created
	return created
end

-- Registers the worktree rows of `root` from `res`: one for each pull request and each branch. A row of `root` that is
-- not in `res` stops to show.
local function register_rows(root: string, res: BranchesResult)
	local name: string = if type(res.name) == "string" then res.name else basename(root)
	local prefix = "wt-" .. fnv1a(root) .. "-"
	local live: { [string]: true } = {}
	for _, target in ipairs(branch_targets(res)) do
		local id = prefix .. fnv1a(target.rowKey)
		live[id] = true
		tern.command({
			id = id,
			title = name .. ": " .. target.rowLabel,
			icon = "branch",
			group = "Worktrees",
			available = function(cx: WindowCx): boolean
				local rows = liveRowsOfRoot[root]
				if rows == nil or rows[id] == nil then
					return false
				end
				local focused = cx.session:focused()
				local cwd = if focused ~= nil then cwdOfPane[focused] else nil
				return cwd ~= nil and rootOfDir[cwd] == root
			end,
			run = function(cx: WindowCx)
				create(cx, root, target.createArgs, target.branch, target.checkout)
			end,
		})
	end
	liveRowsOfRoot[root] = live
end

local function fetch_interval_ms(cx: WindowCx): number
	local ok, minutes = pcall(function()
		return cx.settings:get("git.auto_fetch_minutes")
	end)
	if ok and type(minutes) == "number" and minutes >= 0 then
		return minutes * 60000
	end
	return 5 * 60000
end

-- Whether a background trigger of `store` runs online: `git.auto_fetch_minutes` is more than 0, and at least that time
-- went by since the start of the last online run.
local function network_due(cx: WindowCx, store: BranchesStore): boolean
	local interval = fetch_interval_ms(cx)
	local networkAt = store.networkAt
	return interval > 0 and (networkAt == nil or tern.now() - networkAt >= interval)
end

-- Keeps the answer `res` of `run` in `store`, registers the worktree rows of `root` from it, opens the branch picker
-- of the press that waits for an online answer when `run` has toasts, and shows the toasts of `run`.
local function apply_branches(cx: WindowCx, root: string, store: BranchesStore, run: BranchesRun, res: BranchesResult)
	local hadOnline = store.online
	local before = store.answer
	local answer = keep_last_prs(before, res, run.online)
	store.answer = answer
	store.online = hadOnline or run.online
	register_rows(root, answer)
	local waits = run.online and store.openFor ~= nil
	local reopen = waits and store.openFor == State.startCount and run.notify
	if waits then
		store.openFor = nil
	end
	if reopen then
		show_branch_picker(cx, root, answer)
	end
	if not run.notify then
		return
	end
	if before == nil or not hadOnline then
		cx:toast("info", "Branches loaded")
	elseif same_branch_picker_items(before, answer) then
		cx:toast("info", "Branches refreshed: no changes")
	else
		cx:toast("info", if reopen then "Branches refreshed" else "Branches changed: select Refresh list")
	end
end

-- Shows the toasts of the failed `run`, and stops the wait of the press. After `Refresh list`, the picker opens again
-- with the store answer.
local function fail_branches(cx: WindowCx, root: string, store: BranchesStore, run: BranchesRun, err: CliError)
	if not run.notify then
		return
	end
	local openFor = store.openFor
	store.openFor = nil
	local answer = store.answer
	if store.online and answer ~= nil then
		cx:toast("error", "Branch refresh failed: " .. err.message)
		if openFor == State.startCount then
			show_branch_picker(cx, root, answer)
		end
	else
		toast_error(cx, err)
	end
end

-- `queued` merged with one more request: online when one of the two is online, and with toasts when one of the two
-- has toasts.
local function merge_queued(
	queued: { online: boolean, notify: boolean }?,
	online: boolean,
	notify: boolean
): { online: boolean, notify: boolean }
	return {
		online = online or (queued ~= nil and queued.online),
		notify = notify or (queued ~= nil and queued.notify),
	}
end

-- Starts a `branches` run for `root`, merged with the queued run after the run in flight, which it clears.
local function start_branches(cx: WindowCx, root: string, store: BranchesStore, online: boolean, notify: boolean)
	local merged = merge_queued(store.queued, online, notify)
	store.queued = nil
	local run: BranchesRun = { startedAt = tern.now(), online = merged.online, notify = merged.notify }
	store.run = run
	if run.online then
		store.networkAt = run.startedAt
	end
	if run.notify then
		cx:toast("info", if store.online then "Refreshing branches…" else "Loading branches…")
	end
	local args = { "branches", "--repo", root }
	if not run.online then
		table.insert(args, "--offline")
	end
	cli(args, function(res: BranchesResult, err, cx2)
		if store.run ~= run then
			return
		end
		store.run = nil
		if err == nil then
			apply_branches(cx2, root, store, run, res)
		else
			fail_branches(cx2, root, store, run, err)
		end
		local queued = store.queued
		if queued ~= nil then
			start_branches(cx2, root, store, queued.online, queued.notify)
		end
	end)
end

-- Requests a `branches` run for `root`: online with `online`, and with toasts with `notify`. The rules:
-- I0. Only a press asks for toasts, and a press is online: `notify` is true only with `online`.
-- I1. At most one run of each root is in flight. A run is in flight until it answers, or for the timeout of `cli`
--     (120 s). A run with no answer after that time is lost.
-- I2. A request while a run is in flight starts no run. It sets the one run after it: online when one of the requests
--     is online, and with toasts when one of the requests asks for toasts that the run in flight does not show.
--     I3 is the exception.
-- I3. The press that waits for an online answer (`openFor`) joins an online run in flight and sets no run after it.
--     The run gets toasts, and the run after it loses them. When the run had no toasts, the toast of I4 shows at once.
-- I4. A run starts merged with the run after the run in flight, which it clears. An online run sets `networkAt`. A run
--     with toasts shows `Refreshing branches…` when the store has an online answer, else `Loading branches…`. The run
--     goes into the store before `cli` starts it.
-- I5. The answer of a run that a request replaced is ignored. A successful answer goes through `keep_last_prs` into the
--     store and opens the branch picker of the press that waits for an online answer, when the run has toasts. With
--     toasts it shows `Branches loaded` for the first online answer, `Branches refreshed: no changes` when the picker
--     items are the same, `Branches refreshed` when the run opened the picker again, else
--     `Branches changed: select Refresh list`. A failed answer keeps the store answer. With toasts it shows
--     `Branch refresh failed: <cause>` when the store has an online answer and opens the picker again for the waiting
--     press, else the error. The waiting press stops. Then the run after it starts.
-- I6. The worktree rows register from each successful answer, of each run.
local function request_branches(cx: WindowCx, root: string, online: boolean, notify: boolean)
	local store = store_of(root)
	local run = store.run
	if run == nil or not in_flight(run.startedAt) then
		start_branches(cx, root, store, online, notify)
	elseif notify and run.online and store.openFor == State.startCount then
		if not run.notify then
			run.notify = true
			cx:toast("info", if store.online then "Refreshing branches…" else "Loading branches…")
		end
		local queued = store.queued
		if queued ~= nil then
			queued.notify = false
		end
	else
		store.queued = merge_queued(store.queued, online, notify and not run.notify)
	end
end

-- A background trigger of `root`: a `branches` run with no toasts, online when `git.auto_fetch_minutes` is due.
local function refresh_branches(cx: WindowCx, root: string)
	request_branches(cx, root, network_due(cx, store_of(root)), false)
end

-- `Refresh list` in the branch picker of `root` that showed `shown`, the store answer then. When the store answer has
-- other picker items now, the picker opens again with it and requests nothing. Else the press waits for the next
-- online answer, and requests an online run with toasts.
refresh_branch_picker = function(cx: WindowCx, root: string, shown: BranchesResult)
	local store = store_of(root)
	local latest = store.answer :: BranchesResult
	if not same_branch_picker_items(shown, latest) then
		show_branch_picker(cx, root, latest)
		return
	end
	store.openFor = State.startCount
	request_branches(cx, root, true, true)
end

-- Opens the branch picker of `root`. With an online answer in the store it shows that answer at once. Else the press
-- waits for the next online answer, which opens the picker when this press is the latest press. Then it requests an
-- online `branches` with toasts, for this open or the next one.
local function branch_picker(cx: WindowCx, root: string)
	local store = store_of(root)
	local answer = store.answer
	if store.online and answer ~= nil then
		store.openFor = nil
		show_branch_picker(cx, root, answer)
	else
		store.openFor = State.startCount
	end
	request_branches(cx, root, true, true)
end

return {
	branch_picker = branch_picker,
	refresh_branches = refresh_branches,
	refresh_dir = refresh_dir,
	remember_cwd = remember_cwd,
}
