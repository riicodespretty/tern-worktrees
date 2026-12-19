--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local ROOT = "/wt/worktrees"
local WORKTREE = "/wt/worktrees/app/feat"
local CONFIG = Stub.fixture("config", { home = "/home/u" })
type OwnerCase = {
	what: string,
	entry: { [string]: any },
	panes: { Stub.Pane },
	exists: boolean,
	asks: boolean,
}

local function entry_with(owner: string?): { [string]: any }
	return { main = "/r/app", branch = "feat", changed = 0, owner = owner }
end

for _, case in
	{
		{
			what = "owner tern",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = true,
		},
		{
			what = "owner tern and a cwd nested in the worktree",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE .. "/src" } },
			exists = true,
			asks = true,
		},
		{
			what = "owner omp",
			entry = entry_with("omp"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
		{
			what = "no owner",
			entry = entry_with(nil),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
		{
			what = "an unknown owner",
			entry = entry_with("orca"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
		{
			what = "owner tern and a deleted folder",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = false,
			asks = false,
		},
		{
			what = "owner tern and a pane of another tab in the worktree",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE .. "/src" }, { pane = 2, tab = 2, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
	} :: { OwnerCase }
do
	local files = if case.exists then { [WORKTREE .. "/.git"] = "" } else {}
	local function load(): Stub.Harness
		return Stub.load({
			env = Stub.ENV,
			files = files,
			kv = { worktreeRoot = ROOT, worktreeIndex = { [WORKTREE] = case.entry } },
		})
	end

	test(`close_tab {if case.asks then "asks" else "does not ask"} for a worktree with {case.what}`, function()
		local cx = Stub.cx(case.panes, 1)
		local plugin = load()
		eq(plugin.overrides.close_tab(cx), case.asks, "close_tab result")
		plugin:answer("config", CONFIG, 0, cx)
		eq(#cx.asked, if case.asks then 1 else 0, "pickers and prompts opened")
	end)

	test(`tab_closed {if case.asks then "asks" else "does not ask"} for a worktree with {case.what}`, function()
		local before = Stub.cx(case.panes, 1)
		local otherPanes: { Stub.Pane } = {}
		for _, pane in case.panes do
			if pane.tab ~= 1 then
				table.insert(otherPanes, pane)
			end
		end
		local after = Stub.cx(otherPanes, if #otherPanes > 0 then otherPanes[1].pane else nil)
		local plugin = load()
		plugin.handlers.window_start(before)
		plugin.handlers.tab_closed({ tab = 1 }, after)
		plugin:answer("config", CONFIG, 0, after)
		eq(#after.asked, if case.asks then 1 else 0, "pickers and prompts opened")
	end)
end

type ClosePaneCase = { what: string, panes: { Stub.Pane }, asks: boolean }

for _, case in
	{
		{ what = "one pane in the tab", panes = { { pane = 1, tab = 1, cwd = WORKTREE } }, asks = true },
		{
			what = "two panes of the worktree in the tab",
			panes = { { pane = 1, tab = 1, cwd = WORKTREE }, { pane = 2, tab = 1, cwd = WORKTREE } },
			asks = false,
		},
	} :: { ClosePaneCase }
do
	test(`close_pane {if case.asks then "asks" else "does not ask"} for a worktree with {case.what}`, function()
		local cx = Stub.cx(case.panes, 1)
		local plugin = Stub.load({
			env = Stub.ENV,
			files = { [WORKTREE .. "/.git"] = "" },
			kv = { worktreeRoot = ROOT, worktreeIndex = { [WORKTREE] = entry_with("tern") } },
		})
		eq(plugin.overrides.close_pane(cx), case.asks, "close_pane result")
		plugin:answer("config", CONFIG, 0, cx)
		eq(#cx.asked, if case.asks then 1 else 0, "pickers and prompts opened")
	end)
end

runner.finish()
