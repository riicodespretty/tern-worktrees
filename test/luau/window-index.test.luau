--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local ROOT = "/wt/worktrees"
local WORKTREE = "/wt/worktrees/app/feat"
local CONFIG = Stub.fixture("config", { home = "/home/u" })
local LIST_ALL_ARGV = Stub.argv("list-all", {})
local function entry_with(owner: string?): { [string]: any }
	return { main = "/r/app", branch = "feat", changed = 0, owner = owner }
end

test("a list --all answer gives the worktree root without a trailing slash", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app/feat" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { ["/r/app/feat/.git"] = "" } })
	plugin.handlers.window_start(cx)
	plugin:answer(
		"list",
		'{"root":"/r/","worktrees":[{"path":"/r/app/feat","repo":"/src/app","branch":"feat","dirty":false,'
			.. '"changed":0,"owner":"tern"}]}'
	)
	eq(plugin.kv.worktreeRoot, "/r", "remembered worktree root")
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	eq(#cx.asked, 1, "pickers and prompts opened")
end)

test("without a kept worktree root the window half has no ~/.tern-wt/worktrees root", function()
	local OLD = "/home/u/.tern-wt/worktrees/app/x"
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = OLD } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [OLD .. "/.git"] = "gitdir: /src/app/.git/worktrees/x\n" } })
	eq(plugin:status(OLD), nil, "segments in the old default root")
	plugin.handlers.cwd({ pane = 1, path = OLD }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in the old default root")
	eq(plugin.overrides.close_tab(cx), false, "close_tab result")
	eq(#cx.asked, 0, "pickers and prompts opened")
end)

local FEAT = "/wt/worktrees/app/feat"
local OMP = "/wt/7-abc1234"
local LISTED = Stub.fixture("list-all", { root = ROOT, repo = "/r/app", feat = FEAT, omp = OMP })
local BRANCHES = Stub.fixture("branches-offline", { repo = "/r/app" })
local REMOVED = Stub.answer("remove-kept-policy", Stub.worktree_vars("feat"), { branch = "feat" })
local CREATE_X_VARS = Stub.worktree_vars("x")
local CREATED = Stub.fixture("create-created", CREATE_X_VARS)

-- Starts a window with one pane in `cwd`, and answers its `list --all` with LISTED.
local function started(cwd: string): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = cwd } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	return plugin, cx
end

test("window_start writes the worktree index from list --all", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list calls")
	plugin:answer("list", LISTED, 0, cx)
	local feat = plugin.kv.worktreeIndex[FEAT]
	eq(feat.main, "/r/app", "main of feat")
	eq(feat.branch, "feat", "branch of feat")
	eq(feat.changed, 3, "changed of feat")
	eq(feat.owner, "tern", "owner of feat")
	eq(feat.kind, "linked", "kind of feat")
	local omp = plugin.kv.worktreeIndex[OMP]
	eq(omp.main, "/r/app", "main of the omp-owned worktree")
	eq(omp.branch, nil, "branch of the detached omp-owned worktree")
	eq(omp.changed, 0, "changed of the omp-owned worktree")
	eq(omp.owner, "omp", "owner of the omp-owned worktree")
end)

test("a tab that the plugin did not open becomes a worktree tab after one list --all", function()
	local X = "/wt/worktrees/app/x"
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [X .. "/.git"] = "" } })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = X })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	eq(#plugin:pending("list"), 1, "list runs after the tab opened")
	plugin:answer(
		"list",
		'{"root":"/wt/worktrees","worktrees":[{"path":"/wt/worktrees/app/x","repo":"/r/app","branch":"x",'
			.. '"dirty":false,"changed":0,"owner":"tern"}]}',
		0,
		cx
	)
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	eq(#after.asked, 1, "pickers after a close of the tab")
end)

test("a pane in the repository folder of the worktree root starts no repeating list --all", function()
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = ROOT .. "/app" })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs after two ticks of 2 s")
end)

for _, event in { "tab_created", "pane_created" } do
	for _, case in
		{
			{ what = "only in indexed worktrees", cwds = { FEAT, FEAT .. "/src" } },
			{ what = "only outside the worktree root", cwds = { "/home/u", "/tmp/x" } },
		}
	do
		test(`{event} with new panes {case.what} starts no list --all`, function()
			local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
			local cx = Stub.cx(panes, 1)
			local plugin = Stub.load({ env = Stub.ENV })
			plugin.handlers.window_start(cx)
			plugin:answer("list", LISTED, 0, cx)
			plugin:tick(2000)
			for i, cwd in case.cwds do
				table.insert(panes, { pane = i + 1, tab = 2, cwd = cwd })
			end
			plugin.handlers[event]({ tab = 2 }, cx)
			plugin:tick(2000)
			eq(#plugin:pending("list"), 0, "list runs")
		end)
	end
end

test("command_finished events within 2 s start one list --all and one trailing run", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	eq(#plugin:pending("list"), 1, "list runs after two events")
	plugin:answer("list", LISTED, 0, cx)
	eq(#plugin:pending("list"), 0, "list runs right after the answer")
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin.handlers.focus({ pane = 1 }, cx)
	plugin:tick(1999)
	eq(#plugin:pending("list"), 0, "list runs before 2 s")
	plugin:tick(1)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "trailing run")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs after the trailing run")
end)

test("a refresh while list --all runs past 2 s waits for its answer", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin:tick(2500)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	eq(#plugin:pending("list"), 1, "list runs in flight")
	plugin:answer("list", LISTED, 0, cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "run after the answer")
end)

test("command_finished outside the index starts no list", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs")
end)

test("agent_finished in an indexed worktree starts one list --all", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.agent_finished({ pane = 1, result = "done" }, cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list calls")
end)

test("agent_finished outside the index starts no list", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	plugin.handlers.agent_finished({ pane = 1, result = "done" }, cx)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs")
end)

test("a tab that another window opened becomes a worktree tab when one of its panes gets focus", function()
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({
		env = Stub.ENV,
		files = { [WORKTREE .. "/.git"] = "" },
		kv = { worktreeRoot = ROOT, worktreeIndex = { [WORKTREE] = entry_with("tern") } },
	})
	plugin.handlers.window_start(cx)
	table.insert(panes, { pane = 2, tab = 2, cwd = WORKTREE })
	plugin.handlers.focus({ pane = 2, tab = 2 }, cx)
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	eq(#after.asked, 1, "pickers after a close of the tab")
end)

test("a focus shows the queued error of an invalid options file", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { ["/plugin-data/config.json"] = "{" } })
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	local toast = cx.toasts[#cx.toasts]
	eq(toast ~= nil and toast.title, "tern-worktrees: invalid config.json, using defaults", "toast after the focus")
end)

test("a focus in the root on a folder that the index lacks starts a list --all, and one outside does not", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	cx.session:panes()[1].cwd = "/wt/worktrees/app/new"
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	eq(#plugin:pending("list"), 1, "list runs for a pane in the root that the index lacks")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	cx.session:panes()[1].cwd = "/home/u/new"
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a pane outside the root")
end)

test("a cwd under the root that is not in the index starts a list, and one in the index does not", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = FEAT .. "/src" }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in the index")
	plugin.handlers.cwd({ pane = 1, path = "/wt/worktrees/app/new" }, cx)
	eq(#plugin:pending("list"), 1, "list runs for a new worktree")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = "/home/u/new" }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd outside the root")
end)

local CHECKOUT_ROOT = "/c"
local CHECKOUT = "/c/app-x"
local CHECKOUT_LISTED = Stub.fixture(
	"list-all-checkout",
	{ root = ROOT, checkoutRoot = CHECKOUT_ROOT, repo = "/r/app", feat = FEAT, checkout = CHECKOUT }
)
-- A `list --all` answer with the checkout root `checkoutRoot` (a JSON value) and no worktree.
local function empty_list(checkoutRoot: string): string
	return `\{"root":"{ROOT}","checkoutRoot":{checkoutRoot},"worktrees":[]}`
end

test("a list --all answer gives the checkout root without a trailing slash", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list('"/c/"'), 0, cx)
	eq(plugin.kv.checkoutRoot, CHECKOUT_ROOT, "remembered checkout root")
end)

test("a list --all answer with checkoutRoot null deletes the checkout root, so a cwd there starts no list", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT, checkoutRoot = CHECKOUT_ROOT } })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list("null"), 0, cx)
	eq(plugin.kv.checkoutRoot, nil, "kept checkout root")
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = CHECKOUT }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in the old checkout root")
end)

test("a cwd in the checkout root that is not in the index starts a list, and one in the index does not", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list('"/c"'), 0, cx)
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = CHECKOUT }, cx)
	eq(#plugin:pending("list"), 1, "list runs for a checkout that the index lacks")
	plugin:answer("list", CHECKOUT_LISTED, 0, cx)
	eq(plugin.kv.worktreeIndex[CHECKOUT].kind, "checkout", "kind of the checkout row")
	eq(plugin.kv.worktreeIndex[CHECKOUT].owner, "tern", "owner of the checkout row")
	eq(plugin.kv.worktreeIndex[FEAT].kind, "linked", "kind of the linked row")
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = CHECKOUT .. "/src" }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in an indexed checkout")
end)

test("a tab in a checkout that the plugin did not open becomes a worktree tab after one list --all", function()
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [CHECKOUT .. "/.git"] = "" } })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list('"/c"'), 0, cx)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = CHECKOUT })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	eq(#plugin:pending("list"), 1, "list runs after the tab opened")
	plugin:answer("list", CHECKOUT_LISTED, 0, cx)
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	eq(#after.asked, 1, "pickers after a close of the tab")
end)

test(
	"a cwd into a new worktree after a list --all whose callback Tern dropped for 120 s starts one list --all",
	function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
		local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
		plugin.handlers.window_start(cx)
		local dropped = plugin:take("list")[1]
		eq(table.concat(dropped.argv, " ", 2), LIST_ALL_ARGV, "dropped run")
		dropped:respond(LISTED, 0, nil)
		plugin:tick(120001)
		plugin.handlers.cwd({ pane = 1, path = "/wt/worktrees/app/new" }, cx)
		eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list runs after the cwd")
		plugin:answer("list", LISTED, 0, cx)
		dropped:respond('{"root":"/wt/worktrees","worktrees":[]}', 0, cx)
		eq(plugin.kv.worktreeIndex[FEAT].branch, "feat", "entry after the late answer of the dropped run")
		eq(#plugin:pending("list"), 0, "list runs after the late answer")
	end
)

for _, lost in { "fails", "is dropped" } do
	test(`after a window_start list --all that {lost}, a refresh list --all remembers the root`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = FEAT .. "/src" } }, 1)
		local plugin = Stub.load({
			env = Stub.ENV,
			kv = { worktreeIndex = { [FEAT] = { main = "/r/app", branch = "feat", changed = 3, owner = "tern" } } },
		})
		plugin.handlers.window_start(cx)
		if lost == "fails" then
			plugin.handlers.focus({ pane = 1 }, cx)
			plugin:answer("list", '{"error":{"code":"cli_failed","message":"x"}}', 1, cx)
			plugin:tick(2000)
		else
			plugin:take("list")[1]:respond(LISTED, 0, nil)
			plugin:tick(120001)
			plugin.handlers.focus({ pane = 1 }, cx)
		end
		plugin:answer("list", LISTED, 0, cx)
		eq(plugin.kv.worktreeRoot, ROOT, "remembered worktree root")
		plugin:tick(2000)
		plugin.handlers.cwd({ pane = 1, path = ROOT .. "/app/new" }, cx)
		eq(#plugin:pending("list"), 1, "list runs for a new worktree")
	end)
end

for _, case in
	{
		{ what = 'with root "/"', stdout = '{"root":"/","worktrees":[]}', status = 0 },
		{ what = "with no root", stdout = '{"worktrees":[]}', status = 0 },
		{ what = "with an error", stdout = '{"error":{"code":"cli_failed","message":"x"}}', status = 1 },
	}
do
	test(`a list --all answer {case.what} keeps the kept root`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
		local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
		plugin.handlers.window_start(cx)
		plugin:answer("list", case.stdout, case.status, cx)
		eq(plugin.kv.worktreeRoot, ROOT, "kept worktree root")
	end)
end

for _, gap in { 10, 0 } do
	test(`an entry from a create answer {gap} ms after a list --all started survives its answer`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1, { fail = { new_tab = true } })
		local plugin = Stub.load({ env = Stub.ENV })
		plugin.handlers.window_start(cx)
		plugin:tick(gap)
		plugin:pick_branch(cx, "b:x", BRANCHES)
		plugin:answer_create(cx, CREATED)
		plugin:answer("list", LISTED, 0, cx)
		eq(plugin.kv.worktreeIndex["/wt/worktrees/app/x"].branch, "x", "entry from the create answer")
		eq(plugin.kv.worktreeIndex[FEAT].branch, "feat", "entry from list")
	end)
end

test("list --all rows without a string path or repo write no index entry", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer(
		"list",
		'{"root":"/wt/worktrees","worktrees":['
			.. '{"path":"/wt/worktrees/app/norepo","branch":"x","changed":0},'
			.. '{"path":5,"repo":"/r/app","branch":"y","changed":0},'
			.. '{"path":"/wt/worktrees/app/feat","repo":"/r/app","branch":"feat","changed":0}]}',
		0,
		cx
	)
	local stored = plugin.kv.worktreeIndex
	eq(stored["/wt/worktrees/app/norepo"], nil, "entry of the row without repo")
	eq(stored[5], nil, "entry of the row with a number path")
	eq(stored[FEAT].main, "/r/app", "entry of the well-formed row")
end)

test("a remove deletes the index entry", function()
	local plugin, cx = started(FEAT .. "/src")
	local call = Stub.call()
	plugin.exports.remove(FEAT, nil, cx, call)
	plugin:answer("remove", REMOVED, 0, cx)
	eq(plugin.kv.worktreeIndex[FEAT], nil, "removed entry")
	eq(plugin.kv.worktreeIndex[OMP].main, "/r/app", "other entry")
end)

test("a teardown from the close-tab picker deletes the index entry", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = FEAT .. "/src" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [FEAT .. "/.git"] = "" }, cx = cx })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	cx.asked[1].next(Stub.item(cx.asked[1], "teardown"), nil, cx)
	plugin:answer("remove", REMOVED, 0, cx)
	eq(plugin.kv.worktreeIndex[FEAT], nil, "removed entry")
end)

-- Starts a window over the shared `kv`, with a pane in /r/app, and answers its `list --all` with LISTED.
local function window_over(kv: { [string]: any }): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1, { fail = { new_tab = true } })
	local plugin = Stub.load({ env = Stub.ENV, kv = kv })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	return plugin, cx
end

-- Creates the worktree of `branch` in /wt/worktrees/app from the branch picker of the window that `plugin` loaded.
local function create_in(plugin: Stub.Harness, cx: any, branch: string)
	plugin:pick_branch(
		cx,
		"b:" .. branch,
		Stub.answer("branches-offline", { repo = "/r/app" }, { branches = { branch } })
	)
	plugin:answer_create(cx, Stub.fixture("create-created", Stub.worktree_vars(branch)))
end

test("a create or remove in one window keeps the entries that another window wrote to kv", function()
	local X, Y = "/wt/worktrees/app/x", "/wt/worktrees/app/y"
	local kv: { [string]: any } = {}
	local a, cxA = window_over(kv)
	local b, cxB = window_over(kv)
	create_in(a, cxA, "x")
	create_in(b, cxB, "y")
	eq(kv.worktreeIndex[X] ~= nil, true, "X in kv after B's create")
	eq(kv.worktreeIndex[Y] ~= nil, true, "Y in kv after B's create")
	local call = Stub.call()
	b.exports.remove(FEAT, nil, cxB, call)
	b:answer("remove", REMOVED, 0, cxB)
	eq(kv.worktreeIndex[FEAT], nil, "FEAT in kv after B's remove")
	eq(kv.worktreeIndex[X] ~= nil, true, "X in kv after B's remove")
	local host = Stub.load({ file = "host.luau", env = Stub.ENV, kv = kv })
	local spawn: any = host.handlers.spawn
	local spec = spawn({ program = "/bin/zsh", args = { "-l" }, cwd = X .. "/src", env = {} })
	eq(spec ~= nil and spec.env.TERN_WT_PATH, X, "TERN_WT_PATH of a new shell in X")
end)

runner.finish()
