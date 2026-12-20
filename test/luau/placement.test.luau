--!strict

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local eq = runner.eq

local NO_SHELL = "setup not run: no new shell in the tab"

-- The `resolve` answer for each folder of the tests: /r/app and its worktrees are in the repository /r/app.
local RESOLVED = serde.encode("json", {
	repos = {
		{ dir = "/r/app", root = "/r/app", name = "app" },
		{ dir = "/r/app/src", root = "/r/app", name = "app" },
		{ dir = "/r/app/.wt/z", root = "/r/app", name = "app" },
		{ dir = "/r/other", root = "/r/other", name = "other" },
		{ dir = "/o/app-w", root = "/r/app", name = "app" },
		{ dir = "/wt/worktrees/app/x", root = "/r/app", name = "app" },
		{ dir = "/wt/worktrees/app/y", root = "/r/app", name = "app" },
	},
})

local function worktree(branch: string): string
	return "/wt/worktrees/app/" .. branch
end

-- Session 1 "other" with tab 1 and session 2 "app" with tab 2.
local TWO_SESSIONS = { { id = 1, name = "other", tabs = { 1 } }, { id = 2, name = "app", tabs = { 2 } } }

local function S(id: number, name: string, ...: number): Stub.SessionRecord
	return { id = id, name = name, tabs = { ... } }
end

-- Pane 1 in tab 1 at `first`, then pane 2 in tab 2 at `second`.
local function two(first: string, second: string): { Stub.Pane }
	return { { pane = 1, tab = 1, cwd = first }, { pane = 2, tab = 2, cwd = second } }
end

-- Pane 1 in tab 1 at `first`, then the parked pane 3 of the worktree x, at its prompt.
local function parked(first: string): { Stub.Pane }
	return { { pane = 1, tab = 1, cwd = first }, { pane = 3, cwd = worktree("x"), parked = true, at_prompt = true } }
end

-- Runs the Carly `create` of `branch` (default x) over `cx`, answers `create` and `resolve`, and returns the replies.
local function carly_create(plugin: Stub.Harness, cx: any, branch: string?): { any }
	local name = branch or "x"
	local call = Stub.call()
	plugin.exports.create("/r/app", name, nil, cx, call)
	plugin:answer_create(cx, Stub.fixture("create-setup-no-tab", Stub.worktree_vars(name)), RESOLVED)
	return call.replies
end

-- A scenario of `spec`, then the Carly `create` of x. Returns the harness, the cx and the replies.
local function created(spec: Stub.Scenario): (Stub.Harness, any, { any })
	local plugin, cx = Stub.scenario(spec)
	return plugin, cx, carly_create(plugin, cx)
end

-- The id of the session that holds `tab`, or nil.
local function session_of_tab(cx: any, tab: number?): number?
	for _, s in cx.session:sessions() do
		if table.find(s.tabs, tab) ~= nil then
			return s.id
		end
	end
	return nil
end

-- Sets the shell `pane` at its prompt, runs the setup poll, and checks that the setup of the worktree x went into it.
local function typed_in(plugin: Stub.Harness, cx: any, pane: number)
	eq(Stub.pane(cx, pane).cwd, worktree("x"), "cwd of the new shell")
	Stub.pane(cx, pane).at_prompt = true
	plugin:tick(200)
	eq(#cx.typed == 1 and cx.typed[1].pane, pane, "typed pane")
end

-- Checks the first warning of `replies` and the setup toasts: both say `warning`.
local function warned(cx: any, replies: { any }, warning: string)
	eq(replies[1].warnings[1], warning, "warning")
	local titles: { string } = {}
	for _, t in Stub.setup_toasts(cx) do
		table.insert(titles, t.title)
	end
	eq(table.concat(titles, "; "), string.upper(string.sub(warning, 1, 1)) .. string.sub(warning, 2), "setup toasts")
end

-- Two sessions of the repository, `oldest` and the current `later`, each with one tab: the tab opens in the oldest.
local function oldest_wins(oldest: number, later: number): { [string]: any }
	local fresh = later + 1
	return {
		name = `two sessions of the repository, {oldest} and {later} current: the tab opens in the oldest session`,
		spec = {
			panes = { { pane = later, tab = later, cwd = "/r/app" }, { pane = oldest, tab = oldest, cwd = "/r/app" } },
			focused = later,
			sessions = { S(oldest, "app", oldest), S(later, "app 2", later) },
			current = later,
		},
		effects = `switch {oldest}; new_tab → tab {fresh}, pane {fresh}; name_tab {fresh} x`,
	}
end

-- Each window, the effects of the Carly `create` of x over it, then the shell that gets the setup line, or the
-- warning of a setup that did not run.
runner.cases({
	{
		name = "a worktree with a tab in the current session gets focus, no switch and no name",
		spec = { panes = two("/r/app", worktree("x")) },
		effects = "focus 2",
		warning = "setup not run: the tab was open before",
	},
	{
		name = "a worktree with a tab in a different session switches to it, then focuses the tab",
		spec = { panes = two("/r/other", worktree("x")), sessions = TWO_SESSIONS },
		effects = "switch 2; focus 2",
	},
	{
		name = "with no current session, a worktree with a tab gets no switch",
		spec = { panes = two("/r/app", worktree("x")), sessions = { S(1, "app", 1), S(2, "x", 2) }, current = 9 },
		effects = "focus 2",
	},
	{
		name = "with no current session, a new tab switches to the repository session",
		spec = { panes = { { pane = 1, tab = 1, cwd = "/r/app" } }, sessions = { S(1, "app", 1) }, current = 9 },
		effects = "switch 1; new_tab → tab 2, pane 2; name_tab 2 x",
	},
	{
		name = "a repository session with a tab gets a new tab named after the branch, and the setup goes into its shell",
		spec = { panes = two("/r/other", "/r/app"), sessions = TWO_SESSIONS },
		effects = "switch 2; new_tab → tab 3, pane 3; name_tab 3 x",
		typed = 3,
	},
	{
		name = "a parked pane of the worktree moves into a new tab of the repository session",
		spec = { panes = parked("/r/app") },
		effects = "unpark 3 → tab 1; move_to_new_tab 3 1 → tab 2; name_tab 2 x",
		warning = NO_SHELL,
	},
	{
		name = "a parked pane that does not move parks again, and a new tab gets the setup",
		spec = { panes = parked("/r/app"), fail = { move_to_new_tab = true } },
		effects = "unpark 3 → tab 1; move_to_new_tab 3 1 failed; park 3; new_tab → tab 2, pane 4; name_tab 2 x",
		typed = 4,
	},
	{
		name = "a parked pane that does not unpark leaves the tab to a new shell, which gets the setup",
		spec = { panes = parked("/r/app"), fail = { unpark = true } },
		effects = "unpark 3 failed; new_tab → tab 2, pane 4; name_tab 2 x",
		typed = 4,
	},
	{
		name = "a repository with no session gets a session named after it, with the parked pane in its first tab",
		spec = { panes = parked("/r/other") },
		effects = "create_session 2 app → tab 2, pane 4; unpark 3 → tab 2; close 4; name_tab 2 x",
		warning = NO_SHELL,
	},
	{
		name = "a new session with no tab opens no tab",
		spec = { panes = { { pane = 1, tab = 1, cwd = "/r/other" } }, fail = { create = true } },
		effects = "create_session 2 app → no tab",
		warning = "setup not run: no tab opened",
	},
	oldest_wins(1, 3),
	oldest_wins(2, 5),
}, function(case)
	local plugin, cx, replies = created(case.spec)
	eq(Stub.effects(cx), case.effects, "effects")
	if case.typed ~= nil then
		typed_in(plugin, cx, case.typed)
		eq(replies[1].setup.typed, true, "setup typed")
	elseif case.warning ~= nil then
		warned(cx, replies, case.warning)
	end
end)

-- A window with session 1 of /r/other (current) and session 2 of /r/app, whose tab 2 holds pane 2. The worktree x
-- is in parked pane 3 of session 2. The hotkey runs one time while tab 2 is open, then pane 2 parks. Then `change`
-- runs, the hotkey runs again when `change` is set, and the Carly `create` of x runs.
local function tabless_session(change: ((cx: any) -> ())?): (any, { any })
	local plugin, cx = Stub.scenario({
		panes = {
			{ pane = 1, tab = 1, cwd = "/r/other" },
			{ pane = 2, tab = 2, cwd = "/r/app" },
			{ pane = 3, cwd = worktree("x"), parked = true, at_prompt = true, session = 2 },
		} :: { Stub.Pane },
		sessions = TWO_SESSIONS,
	})
	plugin:press(cx, RESOLVED)
	cx.layout:park(2)
	table.clear(cx.effects)
	if change ~= nil then
		change(cx)
		plugin:press(cx, RESOLVED)
	end
	return cx, carly_create(plugin, cx)
end

local TABLESS = "switch 2; new_tab → tab 3, pane 4; unpark 3 → tab 3; close 4; name_tab 3 x"

runner.test("a repository session with no tab gets a tab, the parked pane goes into it and its shell closes", function()
	local cx, replies = tabless_session()
	eq(Stub.effects(cx), TABLESS, "effects")
	warned(cx, replies, NO_SHELL)
end)

runner.test("a session with no tab keeps its repository over a second resolve", function()
	local cx = tabless_session(function() end)
	eq(Stub.effects(cx), TABLESS, "effects")
end)

runner.test("a closed session drops its repository, and the worktree gets a new session", function()
	local cx = tabless_session(function(window: any)
		table.remove(window.records, 2)
		table.remove(window.session:panes(), 3)
		table.remove(window.session:panes(), 2)
	end)
	eq(Stub.effects(cx), "create_session 2 app → tab 2, pane 2; name_tab 2 x", "effects")
end)

runner.test("a repository with no session gets exactly one new session, and its next worktree reuses it", function()
	local plugin, cx = created({ panes = { { pane = 1, tab = 1, cwd = "/r/other" } } })
	eq(Stub.effects(cx), "create_session 2 app → tab 2, pane 2; name_tab 2 x", "effects after x")
	typed_in(plugin, cx, 2)
	table.clear(cx.effects)
	carly_create(plugin, cx, "y")
	eq(Stub.effects(cx), "new_tab → tab 3, pane 3; name_tab 3 y", "effects after y")
end)

-- The session that gets the new tab of a worktree of /r/app, when two or more sessions could get it. /o/app-w is a
-- linked worktree of /r/app outside it, /r/app/.wt/z is a linked worktree of /r/app in it, and /r/app/src is a folder
-- of the main checkout. Session 4 is current. Each row: the folder of pane 1 (tab 1) and of pane 2 (tab 2), the
-- sessions, and the session that wins.
runner.cases(
	{
		{
			name = "a session with the main checkout beats a lower id session whose first pane is a linked worktree",
			panes = two("/o/app-w", "/r/app/src"),
			sessions = { S(4, "Default", 1), S(9, "work", 2) },
			want = 9,
		},
		{
			name = "a session with the main checkout beats a lower id session named after the repository",
			panes = two("/o/app-w", "/r/app"),
			sessions = { S(4, "app", 1), S(9, "work", 2) },
			want = 9,
		},
		{
			name = "a linked worktree in the main checkout folder is not the main checkout",
			panes = two("/r/app/.wt/z", "/r/app"),
			sessions = { S(4, "Default", 1), S(9, "work", 2) },
			want = 9,
		},
		{
			name = "a session named after the repository beats a lower id session without the main checkout",
			panes = two("/o/app-w", worktree("y")),
			sessions = { S(4, "Default", 1), S(9, "app", 2) },
			want = 9,
		},
		{
			name = "a session named after the repository that shows no folder of it beats a session that shows one",
			panes = two("/o/app-w", "/r/other"),
			sessions = { S(4, "Default", 1), S(9, "app", 2) },
			want = 9,
		},
		{
			name = "with no main checkout and no name, the lowest id of the sessions that show the repository wins",
			panes = {
				{ pane = 1, tab = 1, cwd = "/r/other" },
				{ pane = 2, tab = 2, cwd = "/o/app-w" },
				{ pane = 3, tab = 3, cwd = worktree("y") },
			},
			sessions = { S(4, "Default", 1), S(9, "b", 3), S(7, "a", 2) },
			want = 7,
		},
		{
			name = "a session whose first pane is in another repository and a later pane in the repository shows it",
			panes = two("/r/other", "/o/app-w"),
			sessions = { S(4, "Default", 1, 2) },
			want = 4,
		},
	} :: { any },
	function(case)
		local sessions: { Stub.SessionRecord } = case.sessions
		local _, cx = created({
			panes = case.panes,
			sessions = sessions,
			current = 4,
			kv = {
				worktreeIndex = { ["/r/app/.wt/z"] = { main = "/r/app", branch = "z", changed = 0, owner = "omp" } },
			},
		})
		local named: number? = nil
		for tab, name in cx.names do
			if name == "x" then
				named = tab
			end
		end
		eq(#cx.records, #sessions, "sessions")
		eq(session_of_tab(cx, named), case.want, "session of the new tab")
	end
)

runner.test("the index entry of the worktree is there when the first effect runs", function()
	local plugin, cx = Stub.scenario({})
	local seen: any = false
	cx.on_effect = function(_line: string)
		if seen == false then
			local stored = plugin.kv.worktreeIndex
			seen = if stored ~= nil then stored[worktree("x")] else nil
		end
	end
	carly_create(plugin, cx)
	eq(cx.effects[1], "new_tab → tab 2, pane 2", "first effect")
	local want = '{"branch":"x","changed":0,"kind":"linked","main":"/r/app","owner":"tern"}'
	eq(seen and serde.encode("json", seen), want, "entry")
end)

runner.finish()
