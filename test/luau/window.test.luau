--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local WORKTREE = "/wt/worktrees/app/feat"
local NESTED = WORKTREE .. "/src"

-- The window over the index of WORKTREE with `owner`, with its folder on disk when `exists`.
local function load(panes: { Stub.Pane }, owner: string?, exists: boolean): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({
		panes = panes,
		root = "/wt/worktrees",
		kv = { worktreeIndex = { [WORKTREE] = { main = "/r/app", branch = "feat", changed = 0, owner = owner } } },
		files = if exists then { [WORKTREE .. "/.git"] = "" } else {},
	})
	return plugin, cx
end

local function asks(word: boolean): string
	return if word then "asks" else "does not ask"
end

-- Each row: what the worktree has, its owner, the folder of pane 1, a pane 2 of tab 2 in the worktree, whether its
-- folder exists, and whether a close asks for a teardown.
for _, row in
	{
		{ "owner tern", "tern", WORKTREE, false, true, true },
		{ "owner tern and a cwd nested in the worktree", "tern", NESTED, false, true, true },
		{ "owner omp", "omp", WORKTREE, false, true, false },
		{ "no owner", nil, WORKTREE, false, true, false },
		{ "an unknown owner", "orca", WORKTREE, false, true, false },
		{ "owner tern and a deleted folder", "tern", WORKTREE, false, false, false },
		{ "owner tern and a pane of another tab in the worktree", "tern", NESTED, true, true, false },
	} :: { { any } }
do
	local what, owner, exists, asked = row[1], row[2], row[5], row[6]
	local function panes(): { Stub.Pane }
		local list: { Stub.Pane } = { { pane = 1, tab = 1, cwd = row[3] } }
		if row[4] then
			table.insert(list, { pane = 2, tab = 2, cwd = WORKTREE })
		end
		return list
	end

	test(`close_tab {asks(asked)} for a worktree with {what}`, function()
		local plugin, cx = load(panes(), owner, exists)
		eq(plugin.overrides.close_tab(cx), asked, "close_tab result")
		plugin:answer("config", Stub.CONFIG, 0, cx)
		eq(#cx.asked, if asked then 1 else 0, "pickers and prompts opened")
	end)

	test(`tab_closed {asks(asked)} for a worktree with {what}`, function()
		local plugin, before = load(panes(), owner, exists)
		local otherPanes: { Stub.Pane } = if row[4] then { { pane = 2, tab = 2, cwd = WORKTREE } } else {}
		local after = Stub.cx(otherPanes, if #otherPanes > 0 then 2 else nil)
		plugin.handlers.window_start(before)
		plugin.handlers.tab_closed({ tab = 1 }, after)
		plugin:answer("config", Stub.CONFIG, 0, after)
		eq(#after.asked, if asked then 1 else 0, "pickers and prompts opened")
	end)
end

runner.cases({
	{ what = "one pane in the tab", panes = { { pane = 1, tab = 1, cwd = WORKTREE } }, asks = true },
	{
		what = "two panes of the worktree in the tab",
		panes = { { pane = 1, tab = 1, cwd = WORKTREE }, { pane = 2, tab = 1, cwd = WORKTREE } },
		asks = false,
	},
}, function(case)
	return `close_pane {asks(case.asks)} for a worktree with {case.what}`
end, function(case)
	local plugin, cx = load(case.panes, "tern", true)
	eq(plugin.overrides.close_pane(cx), case.asks, "close_pane result")
	plugin:answer("config", Stub.CONFIG, 0, cx)
	eq(#cx.asked, if case.asks then 1 else 0, "pickers and prompts opened")
end)

runner.finish()
