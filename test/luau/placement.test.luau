--!strict

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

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

-- The tabs of session `id`, joined with commas.
local function tabs_of(cx: any, id: number): string
	for _, s in cx.session:sessions() do
		if s.id == id then
			return table.concat(s.tabs, ",")
		end
	end
	error("no session " .. id)
end

-- Sets the shell `pane` at its prompt, runs the setup poll, and checks that the setup went into it.
local function typed_in(plugin: Stub.Harness, cx: any, pane: number)
	Stub.pane(cx, pane).at_prompt = true
	plugin:tick(200)
	eq(#cx.typed == 1 and cx.typed[1].pane, pane, "typed pane")
end

local function setup_toast_titles(cx: any): string
	local titles: { string } = {}
	for _, t in Stub.setup_toasts(cx) do
		table.insert(titles, t.title)
	end
	return table.concat(titles, "; ")
end

-- Checks the first warning of `replies` and the setup toasts: both say `warning`.
local function warned(cx: any, replies: { any }, warning: string)
	eq(replies[1].warnings[1], warning, "warning")
	eq(setup_toast_titles(cx), string.upper(string.sub(warning, 1, 1)) .. string.sub(warning, 2), "setup toasts")
end

test("a worktree with a tab in the current session gets focus, no switch and no name", function()
	local _, cx, replies =
		created({ panes = { { pane = 1, tab = 1, cwd = "/r/app" }, { pane = 2, tab = 2, cwd = worktree("x") } } })
	eq(Stub.effects(cx), "focus 2", "effects")
	eq(cx.focused, 2, "focused")
	eq(next(cx.names), nil, "tab names")
	warned(cx, replies, "setup not run: the tab was open before")
end)

test("a worktree with a tab in a different session switches to it, then focuses the tab", function()
	local _, cx = created({
		panes = { { pane = 1, tab = 1, cwd = "/r/other" }, { pane = 2, tab = 2, cwd = worktree("x") } },
		sessions = TWO_SESSIONS,
	})
	eq(Stub.effects(cx), "switch 2; focus 2", "effects")
	eq(cx.current, 2, "current session")
	eq(cx.focused, 2, "focused")
end)

-- With no current session (`current` is an id that no session has), a tab that was open before gets no switch, and
-- a new tab switches to the repository session first.
runner.cases({
	{ what = "a worktree with a tab gets no switch", worktree = true, effects = "focus 2" },
	{
		what = "a new tab switches to the repository session",
		worktree = false,
		effects = "switch 1; new_tab → tab 2, pane 2; name_tab 2 x",
	},
}, function(case)
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local sessions: { Stub.SessionRecord } = { { id = 1, name = "app", tabs = { 1 } } }
	if case.worktree then
		table.insert(panes, { pane = 2, tab = 2, cwd = worktree("x") })
		table.insert(sessions, { id = 2, name = "x", tabs = { 2 } })
	end
	local _, cx = created({ panes = panes, sessions = sessions, current = 9 })
	eq(Stub.effects(cx), case.effects, "effects")
end, function(case)
	return `with no current session, {case.what}`
end)

test(
	"a repository session with a tab gets a new tab named after the branch, and the setup goes into its shell",
	function()
		local plugin, cx, replies = created({
			panes = { { pane = 1, tab = 1, cwd = "/r/other" }, { pane = 2, tab = 2, cwd = "/r/app" } },
			sessions = TWO_SESSIONS,
		})
		eq(Stub.effects(cx), "switch 2; new_tab → tab 3, pane 3; name_tab 3 x", "effects")
		eq(session_of_tab(cx, 3), 2, "session of the new tab")
		eq(Stub.pane(cx, 3).cwd, worktree("x"), "cwd of the new shell")
		typed_in(plugin, cx, 3)
		eq(replies[1].setup.typed, true, "setup typed")
	end
)

-- A window with pane 1 of /r/app in tab 1 and the worktree x in parked pane 3 only, then the Carly `create` of x.
local function parked_create(fail: Stub.Fail?): (Stub.Harness, any, { any })
	return created({
		panes = {
			{ pane = 1, tab = 1, cwd = "/r/app" },
			{ pane = 3, cwd = worktree("x"), parked = true, at_prompt = true },
		} :: { Stub.Pane },
		fail = fail,
	})
end

test("a parked pane of the worktree moves into a new tab of the repository session", function()
	local _, cx, replies = parked_create()
	eq(Stub.effects(cx), "unpark 3 → tab 1; move_to_new_tab 3 1 → tab 2; name_tab 2 x", "effects")
	eq(Stub.pane(cx, 3).tab, 2, "tab of the parked pane")
	warned(cx, replies, NO_SHELL)
end)

test("a parked pane that does not move parks again, and a new tab gets the setup", function()
	local plugin, cx = parked_create({ move_to_new_tab = true })
	local want = "unpark 3 → tab 1; move_to_new_tab 3 1 failed; park 3; new_tab → tab 2, pane 4; name_tab 2 x"
	eq(Stub.effects(cx), want, "effects")
	eq(Stub.pane(cx, 3).parked, true, "pane 3 parked")
	typed_in(plugin, cx, 4)
end)

test("a parked pane that does not unpark leaves the tab to a new shell, which gets the setup", function()
	local plugin, cx = parked_create({ unpark = true })
	eq(Stub.effects(cx), "unpark 3 failed; new_tab → tab 2, pane 4; name_tab 2 x", "effects")
	typed_in(plugin, cx, 4)
end)

-- A window with session 1 of /r/other (current) and session 2 of /r/app, whose tab 2 holds pane 2. The worktree x
-- is in parked pane 3 of session 2. The hotkey runs one time while tab 2 is open, then pane 2 parks.
local function tabless_session(): (Stub.Harness, any)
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
	return plugin, cx
end

local TABLESS = "switch 2; new_tab → tab 3, pane 4; unpark 3 → tab 3; close 4; name_tab 3 x"

test("a repository session with no tab gets a tab, the parked pane goes into it and its shell closes", function()
	local plugin, cx = tabless_session()
	local replies = carly_create(plugin, cx)
	eq(Stub.effects(cx), TABLESS, "effects")
	eq(Stub.pane(cx, 3).tab, 3, "tab of the parked pane")
	eq(session_of_tab(cx, 3), 2, "session of the tab")
	eq(replies[1].warnings[1], NO_SHELL, "warning")
end)

test("a session with no tab keeps its repository over a second resolve", function()
	local plugin, cx = tabless_session()
	plugin:press(cx, RESOLVED)
	carly_create(plugin, cx)
	eq(Stub.effects(cx), TABLESS, "effects")
end)

test("a closed session drops its repository, and the worktree gets a new session", function()
	local plugin, cx = tabless_session()
	table.remove(cx.records, 2)
	table.remove(cx.session:panes(), 3)
	table.remove(cx.session:panes(), 2)
	plugin:press(cx, RESOLVED)
	carly_create(plugin, cx)
	eq(Stub.effects(cx), "create_session 2 app → tab 2, pane 2; name_tab 2 x", "effects")
end)

test("a repository with no session gets a session named after it, with the parked pane in its first tab", function()
	local _, cx, replies = created({
		panes = {
			{ pane = 1, tab = 1, cwd = "/r/other" },
			{ pane = 3, cwd = worktree("x"), parked = true, at_prompt = true },
		} :: { Stub.Pane },
	})
	eq(Stub.effects(cx), "create_session 2 app → tab 2, pane 4; unpark 3 → tab 2; close 4; name_tab 2 x", "effects")
	eq(cx.records[2].name, "app", "session name")
	eq(Stub.pane(cx, 3).tab, 2, "tab of the parked pane")
	eq(replies[1].warnings[1], NO_SHELL, "warning")
end)

test("a repository with no session gets exactly one new session, and its next worktree reuses it", function()
	local plugin, cx = created({ panes = { { pane = 1, tab = 1, cwd = "/r/other" } } })
	eq(Stub.effects(cx), "create_session 2 app → tab 2, pane 2; name_tab 2 x", "effects after x")
	typed_in(plugin, cx, 2)
	table.clear(cx.effects)
	carly_create(plugin, cx, "y")
	eq(Stub.effects(cx), "new_tab → tab 3, pane 3; name_tab 3 y", "effects after y")
	eq(#cx.records, 2, "sessions")
end)

runner.cases({ { oldest = 1, later = 3 }, { oldest = 2, later = 5 } }, function(ids)
	local oldest, later = ids.oldest, ids.later
	local _, cx = created({
		panes = { { pane = later, tab = later, cwd = "/r/app" }, { pane = oldest, tab = oldest, cwd = "/r/app" } },
		focused = later,
		sessions = {
			{ id = oldest, name = "app", tabs = { oldest } },
			{ id = later, name = "app 2", tabs = { later } },
		},
		current = later,
	})
	local fresh = later + 1
	eq(Stub.effects(cx), `switch {oldest}; new_tab → tab {fresh}, pane {fresh}; name_tab {fresh} x`, "effects")
	eq(tabs_of(cx, oldest), `{oldest},{fresh}`, "tabs of the oldest session")
	eq(tabs_of(cx, later), `{later}`, "tabs of the current session")
end, function(ids)
	return `two sessions of the repository, {ids.oldest} and {ids.later} current: the tab opens in the oldest session`
end)

-- The session that gets the new tab of a worktree of /r/app, when two or more sessions could get it. /o/app-w is a
-- linked worktree of /r/app outside it, /r/app/.wt/z is a linked worktree of /r/app in it, and /r/app/src is a folder
-- of the main checkout. Session 4 is current. Each row: the folder of pane 1 (tab 1) and of pane 2 (tab 2), the
-- sessions, and the session that wins.
local function two(first: string, second: string): { Stub.Pane }
	return { { pane = 1, tab = 1, cwd = first }, { pane = 2, tab = 2, cwd = second } }
end
local function S(id: number, name: string, ...: number): Stub.SessionRecord
	return { id = id, name = name, tabs = { ... } }
end
runner.cases(
	{
		{
			what = "a session with the main checkout beats a lower id session whose first pane is a linked worktree",
			panes = two("/o/app-w", "/r/app/src"),
			sessions = { S(4, "Default", 1), S(9, "work", 2) },
			want = 9,
		},
		{
			what = "a session with the main checkout beats a lower id session named after the repository",
			panes = two("/o/app-w", "/r/app"),
			sessions = { S(4, "app", 1), S(9, "work", 2) },
			want = 9,
		},
		{
			what = "a linked worktree in the main checkout folder is not the main checkout",
			panes = two("/r/app/.wt/z", "/r/app"),
			sessions = { S(4, "Default", 1), S(9, "work", 2) },
			want = 9,
		},
		{
			what = "a session named after the repository beats a lower id session without the main checkout",
			panes = two("/o/app-w", worktree("y")),
			sessions = { S(4, "Default", 1), S(9, "app", 2) },
			want = 9,
		},
		{
			what = "a session named after the repository that shows no folder of it beats a session that shows one",
			panes = two("/o/app-w", "/r/other"),
			sessions = { S(4, "Default", 1), S(9, "app", 2) },
			want = 9,
		},
		{
			what = "with no main checkout and no name, the lowest id of the sessions that show the repository wins",
			panes = {
				{ pane = 1, tab = 1, cwd = "/r/other" },
				{ pane = 2, tab = 2, cwd = "/o/app-w" },
				{ pane = 3, tab = 3, cwd = worktree("y") },
			},
			sessions = { S(4, "Default", 1), S(9, "b", 3), S(7, "a", 2) },
			want = 7,
		},
		{
			what = "a session whose first pane is in another repository and a later pane in the repository shows it",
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
	end,
	function(case)
		return case.what
	end
)

test("a new session with no tab opens no tab", function()
	local _, cx, replies = created({ panes = { { pane = 1, tab = 1, cwd = "/r/other" } }, fail = { create = true } })
	eq(Stub.effects(cx), "create_session 2 app → no tab", "effects")
	warned(cx, replies, "setup not run: no tab opened")
end)

test("the index entry of the worktree is there when the first effect runs", function()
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
