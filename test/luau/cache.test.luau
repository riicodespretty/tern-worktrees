--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local REPO = "/r/app"
local BRANCHES = Stub.BRANCHES
local Y_WORKTREE =
	{ branch = "y", path = "/wt/worktrees/app/y", managed = true, owner = "tern", main = false, kind = "linked" }
local function offline(fields: { [string]: any }): string
	return Stub.answer("branches-offline", { repo = REPO }, fields)
end
local UPDATED = offline({ branches = { "main", "x", "y" }, worktrees = { Y_WORKTREE } })
local STALE = offline({ branches = { "main" }, worktrees = {} })
local OFFLINE = offline({ default = "dev", branches = { "main", "x", "y" }, worktrees = { Y_WORKTREE } })
local FAILED = Stub.FAILED
-- The `branches` answer of the CLI when `gh pr list` fails, for REPO with a worktree of x.
local PR_LIST_FAILED_VARS = Stub.worktree_vars("x")
local PR_LIST_FAILED = Stub.fixture("branches-pr-list-failed", PR_LIST_FAILED_VARS)
local NO_PRS = Stub.answer("branches-pr-list-failed", PR_LIST_FAILED_VARS, { prsFailed = false })
local LOADING = "info Loading branches…"
local LOADED = "info Branches loaded"
local REFRESHING = "info Refreshing branches…"
local CHANGED = "info Branches changed: select Refresh list"
local UNCHANGED = "info Branches refreshed: no changes"
local REFRESHED = "info Branches refreshed"
local FAILED_TOAST = "error Branch refresh failed: fetch failed"
-- The ids of the rows that lead the branch picker, before its pull requests and branches.
local LEAD_ROWS = "new from-issue other refresh"
local CREATED = Stub.fixture("create-created", Stub.worktree_vars("y"))
local REMOVED = Stub.answer("remove-kept-policy", Stub.worktree_vars("x"), { branch = "x" })
local BRANCHES_ARGV, OFFLINE_ARGV = Stub.BRANCHES_ARGV, Stub.OFFLINE_ARGV

local function item_ids(request: any): string
	local ids: { string } = {}
	for _, it in request.opts.items do
		table.insert(ids, it.id .. (if it.detail == "worktree" then "*" else ""))
	end
	return table.concat(ids, " ")
end

local function last_ids(cx: any): string
	return item_ids(cx.asked[#cx.asked])
end

local function toasts(cx: any): string
	return Stub.toast_lines(cx, "branch")
end

local function joined(...: string): string
	return table.concat({ ... }, "; ")
end

-- A window with pane 1 in REPO and `git.auto_fetch_minutes` set to `minutes`. With `once`, each CLI call runs as one
-- process, whose lost answer (a reload) no time limit of the `serve` client ends.
local function window(minutes: number, once: boolean?): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({ fail = { new_tab = true }, settings = { ["git.auto_fetch_minutes"] = minutes } })
	plugin.spawnRaises = once == true
	return plugin, cx
end

-- Presses the new-worktree hotkey and answers its `resolve`. Returns how many pickers and prompts are open.
local function open(plugin: Stub.Harness, cx: any): number
	plugin:press(cx)
	return #cx.asked
end

-- A window(`minutes`) whose branch picker opened a first time with BRANCHES, after it checks the loading and loaded
-- toasts, then clears the toasts.
local function opened(minutes: number?, once: boolean?): (Stub.Harness, any)
	local plugin, cx = window(minutes or 0, once)
	eq(open(plugin, cx), 0, "pickers before branches answers on the first open")
	eq(#plugin:pending("branches"), 1, "branches calls on the first open")
	plugin:answer("branches", BRANCHES, 0, cx)
	eq(#cx.asked, 1, "pickers after the first open")
	eq(toasts(cx), joined(LOADING, LOADED), "toasts after the first open")
	table.clear(cx.toasts)
	return plugin, cx
end

-- `opened`, then a second press whose background `branches` gets `stdout` (none when nil).
local function reopened(stdout: string?, status: number?): (Stub.Harness, any)
	local plugin, cx = opened()
	open(plugin, cx)
	if stdout ~= nil then
		plugin:answer("branches", stdout, status or 0, cx)
	end
	return plugin, cx
end

-- `opened`, then a pick of b:x and its `create` answer, which starts an offline `branches`.
local function created_x(): (Stub.Harness, any)
	local plugin, cx = opened()
	Stub.pick(cx, "b:x", 1)
	plugin:answer_create(cx, CREATED)
	return plugin, cx
end

test("the first open shows a loading toast while branches runs, then a loaded toast", function()
	local plugin, cx = window(0)
	open(plugin, cx)
	eq(toasts(cx), LOADING, "toasts while the first branches runs")
	open(plugin, cx)
	eq(toasts(cx), LOADING, "toasts after a second press during the first branches")
	plugin:answer("branches", BRANCHES, 0, cx)
	eq(#cx.asked, 1, "pickers after branches answers")
	eq(toasts(cx), joined(LOADING, LOADED), "toasts after branches answers")
end)

test("a cached open shows a refreshing toast", function()
	local plugin, cx = opened()
	eq(open(plugin, cx), 2, "pickers after the second open")
	eq(toasts(cx), REFRESHING, "toasts after the second open")
end)

runner.cases({
	{ what = "that changes the picker toasts to select Refresh list", answer = UPDATED, toast = CHANGED },
	{ what = "with the same picker toasts no changes", answer = BRANCHES, toast = UNCHANGED },
	{ what = "compares after it keeps the cached pull requests", answer = PR_LIST_FAILED, toast = UNCHANGED },
}, function(case)
	local _, cx = reopened(case.answer)
	eq(toasts(cx), joined(REFRESHING, case.toast), "toasts after the refresh")
end, function(case)
	return "a background branches " .. case.what
end)

test("a second press during a background branches shows one loading and one finish toast", function()
	local plugin, cx = reopened()
	eq(open(plugin, cx), 3, "pickers after the third press")
	eq(toasts(cx), REFRESHING, "toasts after the third press")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(toasts(cx), joined(REFRESHING, CHANGED), "toasts after the refresh")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(toasts(cx), joined(REFRESHING, CHANGED), "toasts after the rerun")
end)

test("refreshes after a create or a teardown show no toasts", function()
	local plugin, cx = created_x()
	plugin:answer("branches", OFFLINE, 0, cx)
	Stub.remove(plugin, cx, "/wt/worktrees/app/x", REMOVED)
	plugin:answer("branches", STALE, 0, cx)
	eq(toasts(cx), "", "toasts after the create and the teardown")
end)

test("a second open shows the cached picker before branches answers", function()
	local plugin, cx = opened()
	eq(open(plugin, cx), 2, "pickers after the second open, with branches unanswered")
	eq(item_ids(cx.asked[2]), item_ids(cx.asked[1]), "items of the second picker")
	eq(cx.asked[2].opts.placeholder, "Search branches in app", "placeholder")
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "background branches calls")
end)

test("the third open shows the answer of the background branches", function()
	local plugin, cx = reopened(UPDATED)
	eq(open(plugin, cx), 3, "pickers after the third open, with branches unanswered")
	eq(item_ids(cx.asked[3]), LEAD_ROWS .. " b:main b:x b:y*", "items of the third picker")
end)

test("at most one background branches runs per repository", function()
	local plugin, cx = reopened()
	open(plugin, cx)
	eq(#cx.asked, 3, "pickers")
	eq(#plugin:pending("branches"), 1, "branches calls")
	plugin:answer("branches", UPDATED, 0, cx)
	open(plugin, cx)
	eq(#plugin:pending("branches"), 1, "branches calls after the refresh answered")
end)

test("a failed background branches keeps the cache and toasts the cause", function()
	local plugin, cx = reopened(FAILED, 1)
	eq(toasts(cx), joined(REFRESHING, FAILED_TOAST), "toasts after the failed refresh")
	eq(open(plugin, cx), 3, "pickers after the third open")
	eq(item_ids(cx.asked[3]), item_ids(cx.asked[1]), "items of the third picker")
end)

test("a failed first branches still shows its error", function()
	local plugin, cx = window(0)
	open(plugin, cx)
	plugin:answer("branches", FAILED, 1, cx)
	eq(#cx.asked, 0, "pickers")
	eq(Stub.last(cx).title, "fetch failed", "toast title")
	eq(open(plugin, cx), 0, "pickers on the next open, which waits for branches again")
	eq(#plugin:pending("branches"), 1, "branches calls")
end)

test("a background branches with a failed pull request list keeps the cached pull requests", function()
	local plugin, cx = reopened(PR_LIST_FAILED)
	open(plugin, cx)
	Stub.item(cx.asked[#cx.asked], "pr:7")
end)

test(
	"a background branches with prsFailed false replaces the cached pull requests, whatever its warnings say",
	function()
		local plugin, cx = reopened(NO_PRS)
		open(plugin, cx)
		local found, err = pcall(Stub.item, cx.asked[#cx.asked], "pr:7")
		eq(found, false, "pr:7 after an answer with no pull requests")
		eq(err, "no item pr:7", "lookup error")
	end
)

-- A window with pane 1 in REPO and `git.auto_fetch_minutes` 5, whose worktree rows run an online `branches` and get
-- BRANCHES. Five minutes on, a focus on pane 1 runs the next online `branches`, which stays pending.
local function rows_running(): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({
		settings = { ["git.auto_fetch_minutes"] = 5 },
		start = true,
		answers = { { "resolve", Stub.RESOLVED } },
	})
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "first rows branches")
	plugin:answer("branches", BRANCHES, 0, cx)
	plugin:tick(5 * 60000)
	plugin.handlers.focus({ pane = 1 }, cx)
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "next rows branches")
	return plugin, cx
end

runner.cases({
	{ what = "keep their pull requests after an answer with prsFailed true", answer = PR_LIST_FAILED, shows = true },
	{
		what = "drop their pull requests after an answer with prsFailed false, whatever its warnings say",
		answer = NO_PRS,
	},
}, function(case)
	local plugin, cx = rows_running()
	plugin:answer("branches", case.answer, 0, cx)
	local row = Stub.rows(plugin)["app: #7 Fix login"]
	eq(row ~= nil and row.available(cx), case.shows == true, "pull request row")
end, function(case)
	return "the worktree rows " .. case.what
end)

test("a second press during the first branches starts no second one and opens one picker", function()
	local plugin, cx = window(0)
	open(plugin, cx)
	eq(open(plugin, cx), 0, "pickers after the second press")
	eq(#plugin:pending("branches"), 1, "branches calls after the second press")
	plugin:answer("branches", BRANCHES, 0, cx)
	eq(#cx.asked, 1, "pickers after branches answers")
	eq(#plugin:pending("branches"), 0, "branches calls after the answer")
end)

test("a teardown during the first branches runs one more branches after it", function()
	local plugin, cx = window(0)
	open(plugin, cx)
	Stub.remove(plugin, cx, "/wt/worktrees/app/x", REMOVED)
	plugin:answer("branches", BRANCHES, 0, cx)
	eq(#cx.asked, 1, "pickers after the first branches answers")
	eq(plugin:pending_line("branches"), OFFLINE_ARGV, "rerun")
	plugin:answer("branches", STALE, 0, cx)
	open(plugin, cx)
	eq(last_ids(cx), LEAD_ROWS .. " pr:7 b:main", "items after the teardown")
end)

test("a press after a first branches that never answered for 120 s starts it again", function()
	local plugin, cx = window(0, true)
	open(plugin, cx)
	local dropped = plugin:take("branches")
	plugin:tick(120000)
	eq(open(plugin, cx), 0, "pickers after a press at 120 s")
	eq(#plugin:pending("branches"), 0, "branches calls after a press at 120 s")
	plugin:tick(1)
	eq(open(plugin, cx), 0, "pickers after a press after 120 s")
	eq(#plugin:pending("branches"), 1, "branches calls after a press after 120 s")
	plugin:answer("branches", BRANCHES, 0, cx)
	eq(#cx.asked, 1, "pickers after the new branches answers")
	dropped[1]:respond(STALE, 0, cx)
	eq(#cx.asked, 1, "pickers after the late answer of the dropped branches")
	open(plugin, cx)
	eq(last_ids(cx), item_ids(cx.asked[1]), "items after the late answer")
end)

test("a press after a background branches that never answered for 120 s starts a new one", function()
	local plugin, cx = opened(nil, true)
	open(plugin, cx)
	plugin:take("branches")
	plugin:tick(120000)
	eq(open(plugin, cx), 3, "pickers after a press at 120 s")
	eq(#plugin:pending("branches"), 0, "branches calls after a press at 120 s")
	eq(toasts(cx), REFRESHING, "toasts after a press at 120 s")
	plugin:tick(1)
	eq(open(plugin, cx), 4, "pickers after a press after 120 s")
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "new background branches")
	eq(toasts(cx), joined(REFRESHING, REFRESHING), "toasts after a press after 120 s")
	plugin:answer("branches", UPDATED, 0, cx)
	open(plugin, cx)
	eq(last_ids(cx), LEAD_ROWS .. " b:main b:x b:y*", "items after the new background branches")
end)

test("choosing a branch in a cached picker creates its worktree", function()
	local plugin, cx = reopened()
	Stub.pick(cx, "b:x", 2)
	eq(plugin:pending_line("create"), Stub.argv("create-branch", { repo = REPO, branch = "x" }), "create argv")
end)

test("a create refreshes the cache offline and keeps its pull requests and default branch", function()
	local plugin, cx = created_x()
	eq(plugin:pending_line("branches"), OFFLINE_ARGV, "branches calls after the create")
	plugin:answer("branches", OFFLINE, 0, cx)
	open(plugin, cx)
	eq(last_ids(cx), LEAD_ROWS .. " pr:7 b:main b:x b:y*", "items after the create")
	eq(cx.asked[#cx.asked].opts.items[1].detail, "from main", "default branch after the create")
end)

test("a create during an online background branches runs one offline after it", function()
	local plugin, cx = reopened()
	Stub.pick(cx, "b:x", 2)
	plugin:answer_create(cx, CREATED)
	plugin:answer("branches", STALE, 0, cx)
	eq(plugin:pending_line("branches"), OFFLINE_ARGV, "rerun")
	plugin:answer("branches", OFFLINE, 0, cx)
	open(plugin, cx)
	eq(last_ids(cx), LEAD_ROWS .. " b:main b:x b:y*", "items after the create")
end)

test("an open during an offline refresh runs one online after it", function()
	local plugin, cx = created_x()
	eq(open(plugin, cx), 2, "pickers after the open")
	eq(toasts(cx), "", "toasts after the open during the offline refresh")
	plugin:answer("branches", OFFLINE, 0, cx)
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "rerun")
	eq(toasts(cx), REFRESHING, "toasts after the online rerun starts")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(toasts(cx), joined(REFRESHING, CHANGED), "toasts after the online rerun")
	open(plugin, cx)
	eq(last_ids(cx), LEAD_ROWS .. " b:main b:x b:y*", "items after the online rerun")
end)

test("a teardown refreshes the cache offline", function()
	local plugin, cx = opened()
	Stub.remove(plugin, cx, "/wt/worktrees/app/x", REMOVED)
	eq(plugin:pending_line("branches"), OFFLINE_ARGV, "branches calls after the teardown")
	plugin:answer("branches", STALE, 0, cx)
	open(plugin, cx)
	eq(last_ids(cx), LEAD_ROWS .. " pr:7 b:main", "items after the teardown")
end)

-- Rows of `Refresh list` in the first picker after `opened`: the answer of the refresh and what follows.
runner.cases({
	{
		what = "fetches again and opens the picker with the new list",
		answer = UPDATED,
		items = LEAD_ROWS .. " b:main b:x b:y*",
		toast = REFRESHED,
	},
	{ what = "with no changes opens the list again and toasts no changes", answer = BRANCHES, toast = UNCHANGED },
	{
		name = "a failed Refresh list opens the last list again with the error",
		answer = FAILED,
		status = 1,
		toast = FAILED_TOAST,
	},
}, function(case: any)
	local plugin, cx = opened()
	Stub.pick(cx, "refresh", 1)
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "branches calls after Refresh list")
	eq(#cx.asked, 1, "pickers before the answer")
	eq(toasts(cx), REFRESHING, "toasts before the answer")
	plugin:answer("branches", case.answer, case.status or 0, cx)
	eq(#cx.asked, 2, "pickers after the answer")
	eq(item_ids(cx.asked[2]), case.items or item_ids(cx.asked[1]), "items of the new picker")
	eq(toasts(cx), joined(REFRESHING, case.toast), "toasts after the answer")
end, function(case: any)
	return case.name or ("Refresh list " .. case.what)
end)

test("Refresh list during the background branches of an open joins it", function()
	local plugin, cx = reopened()
	Stub.pick(cx, "refresh", 2)
	eq(#plugin:pending("branches"), 1, "branches calls after Refresh list")
	eq(toasts(cx), REFRESHING, "toasts after Refresh list")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(#cx.asked, 3, "pickers after the answer")
	eq(#plugin:pending("branches"), 0, "branches calls after the answer")
	eq(toasts(cx), joined(REFRESHING, REFRESHED), "toasts after the answer")
end)

test("Refresh list after the background branches found changes opens the new list at once", function()
	local plugin, cx = reopened(UPDATED)
	eq(toasts(cx), joined(REFRESHING, CHANGED), "toasts after the background branches")
	Stub.pick(cx, "refresh", 2)
	eq(#cx.asked, 3, "pickers after Refresh list")
	eq(item_ids(cx.asked[3]), LEAD_ROWS .. " b:main b:x b:y*", "items of the new picker")
	eq(#plugin:pending("branches"), 0, "branches calls after Refresh list")
	eq(toasts(cx), joined(REFRESHING, CHANGED), "toasts after Refresh list")
end)

test("Refresh list during an offline refresh waits for the online answer", function()
	local plugin, cx = created_x()
	eq(plugin:pending_line("branches"), OFFLINE_ARGV, "offline refresh after the create")
	Stub.pick(cx, "refresh", 1)
	plugin:answer("branches", OFFLINE, 0, cx)
	eq(#cx.asked, 1, "pickers after the offline answer")
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "online run after the offline answer")
	eq(toasts(cx), REFRESHING, "toasts after the offline answer")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(#cx.asked, 2, "pickers after the online answer")
end)

test("a press during Refresh list wins, and the refresh opens no second picker", function()
	local plugin, cx = opened()
	Stub.pick(cx, "refresh", 1)
	eq(open(plugin, cx), 2, "pickers after the press")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(#cx.asked, 2, "pickers after the answer")
	eq(toasts(cx), joined(REFRESHING, CHANGED), "toasts after the answer")
end)

test("Refresh list during an online run of the rows joins it, and the run after it shows no toasts", function()
	local plugin, cx = rows_running()
	eq(open(plugin, cx), 1, "pickers after the press")
	eq(toasts(cx), "", "toasts after the press")
	Stub.pick(cx, "refresh", 1)
	eq(#plugin:pending("branches"), 1, "branches calls after Refresh list")
	eq(toasts(cx), REFRESHING, "toasts after Refresh list")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(#cx.asked, 2, "pickers after the answer")
	eq(toasts(cx), joined(REFRESHING, REFRESHED), "toasts after the answer")
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "the run after the joined run")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(toasts(cx), joined(REFRESHING, REFRESHED), "toasts after the run after it")
end)

test("a lost Refresh list run opens no picker when a later background run answers", function()
	local plugin, cx = opened(5, true)
	Stub.pick(cx, "refresh", 1)
	plugin:take("branches")
	plugin:tick(5 * 60000)
	plugin.handlers.focus({ pane = 1 }, cx)
	eq(plugin:pending_line("branches"), BRANCHES_ARGV, "background branches after the lost run")
	plugin:answer("branches", UPDATED, 0, cx)
	eq(#cx.asked, 1, "pickers after the background answer")
end)

runner.finish()
