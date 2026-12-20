--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local ROOT = "/wt/worktrees"
local FEAT = "/wt/worktrees/app/feat"
local OMP = "/wt/7-abc1234"
local CONFIG = Stub.CONFIG
local LIST_ALL_ARGV = Stub.argv("list-all", {})
local LISTED = Stub.fixture("list-all", { root = ROOT, repo = "/r/app", feat = FEAT, omp = OMP })
local REMOVED = Stub.answer("remove-kept-policy", Stub.worktree_vars("feat"), { branch = "feat" })
local CREATED = Stub.fixture("create-created", Stub.worktree_vars("x"))
local CHECKOUT_ROOT = "/c"
local CHECKOUT = "/c/app-x"
local CHECKOUT_LISTED = Stub.fixture(
	"list-all-checkout",
	{ root = ROOT, checkoutRoot = CHECKOUT_ROOT, repo = "/r/app", feat = FEAT, checkout = CHECKOUT }
)
local LIST_FAILED = '{"error":{"code":"cli_failed","message":"x"}}'

-- A `list --all` answer with the checkout root `checkoutRoot` (a JSON value) and no worktree.
local function empty_list(checkoutRoot: string): string
	return `\{"root":"{ROOT}","checkoutRoot":{checkoutRoot},"worktrees":[]}`
end

-- A `list --all` answer with the worktree root `root` and one managed worktree of /r/app at `path` on `branch`.
local function one_listed(root: string, path: string, branch: string): string
	return `\{"root":"{root}","worktrees":[\{"path":"{path}","repo":"/r/app","branch":"{branch}","dirty":false,`
		.. '"changed":0,"owner":"tern"}]}'
end

-- Starts a window with one pane in `cwd` (default /r/app) and the scenario fields of `spec`, and answers its
-- `list --all` with `listed` (default LISTED).
local function started(cwd: string?, listed: string?, spec: Stub.Scenario?): (Stub.Harness, any, { Stub.Pane })
	local s: Stub.Scenario = spec or {}
	s.panes = { { pane = 1, tab = 1, cwd = cwd or "/r/app" } }
	s.start = true
	s.answers = { { "list", listed or LISTED } }
	return Stub.scenario(s)
end

-- Closes tab 2 as seen from a window with pane 1 in /r/app, answers `config`, and returns how many pickers opened.
local function close_tab_2(plugin: Stub.Harness): number
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	return #after.asked
end

-- Sends the `cwd` event of pane 1 into `path`.
local function cd(plugin: Stub.Harness, cx: any, path: string)
	plugin.handlers.cwd({ pane = 1, path = path }, cx)
end

local function lists(plugin: Stub.Harness): number
	return #plugin:pending("list")
end

test("a list --all answer gives the worktree root without a trailing slash", function()
	local plugin, cx =
		started("/r/app/feat", one_listed("/r/", "/r/app/feat", "feat"), { files = { ["/r/app/feat/.git"] = "" } })
	eq(plugin.kv.worktreeRoot, "/r", "remembered worktree root")
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	eq(#cx.asked, 1, "pickers and prompts opened")
end)

test("without a kept worktree root the window half has no ~/.tern-wt/worktrees root", function()
	local OLD = "/home/u/.tern-wt/worktrees/app/x"
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = OLD } },
		files = { [OLD .. "/.git"] = "gitdir: /src/app/.git/worktrees/x\n" },
	})
	eq(plugin:status(OLD), nil, "segments in the old default root")
	cd(plugin, cx, OLD)
	eq(lists(plugin), 0, "list runs for a cwd in the old default root")
	eq(plugin.overrides.close_tab(cx), false, "close_tab result")
	eq(#cx.asked, 0, "pickers and prompts opened")
end)

test("window_start writes the worktree index from list --all", function()
	local plugin, cx = Stub.scenario({ panes = { { pane = 1, tab = 1, cwd = "/home/u" } }, start = true })
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list calls")
	plugin:answer("list", LISTED, 0, cx)
	same(
		plugin.kv.worktreeIndex,
		{
			[FEAT] = { main = "/r/app", branch = "feat", changed = 3, owner = "tern", kind = "linked" },
			[OMP] = { main = "/r/app", changed = 0, owner = "omp", kind = "linked" },
		} :: { [string]: any },
		"worktreeIndex"
	)
end)

-- A window started in /r/app, 2 s later, whose new tab 2 holds a pane in `cwd`, after `tab_created`.
local function new_tab_in(cwd: string, spec: Stub.Scenario?, listed: string?): (Stub.Harness, any)
	local plugin, cx, panes = started("/r/app", listed, spec)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = cwd })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	return plugin, cx
end

test("a tab that the plugin did not open becomes a worktree tab after one list --all", function()
	local X = "/wt/worktrees/app/x"
	local plugin, cx = new_tab_in(X, { files = { [X .. "/.git"] = "" } })
	eq(lists(plugin), 1, "list runs after the tab opened")
	plugin:answer("list", one_listed(ROOT, X, "x"), 0, cx)
	eq(close_tab_2(plugin), 1, "pickers after a close of the tab")
end)

test("a tab in a checkout that the plugin did not open becomes a worktree tab after one list --all", function()
	local plugin, cx = new_tab_in(CHECKOUT, { files = { [CHECKOUT .. "/.git"] = "" } }, empty_list('"/c"'))
	eq(lists(plugin), 1, "list runs after the tab opened")
	plugin:answer("list", CHECKOUT_LISTED, 0, cx)
	eq(close_tab_2(plugin), 1, "pickers after a close of the tab")
end)

test("a pane in the repository folder of the worktree root starts no repeating list --all", function()
	local plugin, cx = new_tab_in(ROOT .. "/app")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	plugin:tick(2000)
	eq(lists(plugin), 0, "list runs after two ticks of 2 s")
end)

for _, event in { "tab_created", "pane_created" } do
	runner.cases({
		{ what = "only in indexed worktrees", cwds = { FEAT, FEAT .. "/src" } },
		{ what = "only outside the worktree root", cwds = { "/home/u", "/tmp/x" } },
	}, function(case)
		local plugin, cx, panes = started()
		plugin:tick(2000)
		for i, cwd in case.cwds do
			table.insert(panes, { pane = i + 1, tab = 2, cwd = cwd })
		end
		plugin.handlers[event]({ tab = 2 }, cx)
		plugin:tick(2000)
		eq(lists(plugin), 0, "list runs")
	end, function(case)
		return `{event} with new panes {case.what} starts no list --all`
	end)
end

test("command_finished events within 2 s start one list --all and one trailing run", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	eq(lists(plugin), 1, "list runs after two events")
	plugin:answer("list", LISTED, 0, cx)
	eq(lists(plugin), 0, "list runs right after the answer")
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin.handlers.focus({ pane = 1 }, cx)
	plugin:tick(1999)
	eq(lists(plugin), 0, "list runs before 2 s")
	plugin:tick(1)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "trailing run")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	eq(lists(plugin), 0, "list runs after the trailing run")
end)

test("a refresh while list --all runs past 2 s waits for its answer", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin:tick(2500)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	eq(lists(plugin), 1, "list runs in flight")
	plugin:answer("list", LISTED, 0, cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "run after the answer")
end)

-- `command_finished` and `agent_finished` of a pane in `cwd`: one list --all in an indexed worktree, none outside.
for _, event in { "command_finished", "agent_finished" } do
	runner.cases({
		{ cwd = FEAT .. "/src", what = "in an indexed worktree starts one list --all", argv = LIST_ALL_ARGV },
		{ cwd = "/home/u", what = "outside the index starts no list", argv = "" },
	}, function(case)
		local plugin, cx = started(case.cwd)
		plugin:tick(2000)
		plugin.handlers[event]({ pane = 1, result = "done" }, cx)
		plugin:tick(if case.argv == "" then 2000 else 0)
		eq(plugin:pending_line("list"), case.argv, "list calls")
	end, function(case)
		return `{event} {case.what}`
	end)
end

test("a tab that another window opened becomes a worktree tab when one of its panes gets focus", function()
	local WORKTREE = FEAT
	local plugin, cx, panes = Stub.scenario({
		root = ROOT,
		index = { [WORKTREE] = { main = "/r/app", branch = "feat", changed = 0, owner = "tern" } },
		start = true,
	})
	table.insert(panes, { pane = 2, tab = 2, cwd = WORKTREE })
	plugin.handlers.focus({ pane = 2, tab = 2 }, cx)
	eq(close_tab_2(plugin), 1, "pickers after a close of the tab")
end)

test("a focus shows the queued error of an invalid options file", function()
	local plugin, cx = Stub.scenario({ files = { ["/plugin-data/config.json"] = "{" } })
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	local toast = Stub.last(cx)
	eq(toast ~= nil and toast.title, "tern-worktrees: invalid config.json, using defaults", "toast after the focus")
end)

test("a focus in the root on a folder that the index lacks starts a list --all, and one outside does not", function()
	local plugin, cx, panes = started("/home/u")
	plugin:tick(2000)
	panes[1].cwd = "/wt/worktrees/app/new"
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	eq(lists(plugin), 1, "list runs for a pane in the root that the index lacks")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	panes[1].cwd = "/home/u/new"
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	eq(lists(plugin), 0, "list runs for a pane outside the root")
end)

test("a cwd under the root that is not in the index starts a list, and one in the index does not", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	cd(plugin, cx, FEAT .. "/src")
	eq(lists(plugin), 0, "list runs for a cwd in the index")
	cd(plugin, cx, "/wt/worktrees/app/new")
	eq(lists(plugin), 1, "list runs for a new worktree")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	cd(plugin, cx, "/home/u/new")
	eq(lists(plugin), 0, "list runs for a cwd outside the root")
end)

test("a list --all answer gives the checkout root without a trailing slash", function()
	local plugin = started("/home/u", empty_list('"/c/"'))
	eq(plugin.kv.checkoutRoot, CHECKOUT_ROOT, "remembered checkout root")
end)

test("a list --all answer with checkoutRoot null deletes the checkout root, so a cwd there starts no list", function()
	local plugin, cx = started("/home/u", empty_list("null"), { kv = { checkoutRoot = CHECKOUT_ROOT }, root = ROOT })
	eq(plugin.kv.checkoutRoot, nil, "kept checkout root")
	plugin:tick(2000)
	cd(plugin, cx, CHECKOUT)
	eq(lists(plugin), 0, "list runs for a cwd in the old checkout root")
end)

test("a cwd in the checkout root that is not in the index starts a list, and one in the index does not", function()
	local plugin, cx = started("/home/u", empty_list('"/c"'))
	plugin:tick(2000)
	cd(plugin, cx, CHECKOUT)
	eq(lists(plugin), 1, "list runs for a checkout that the index lacks")
	plugin:answer("list", CHECKOUT_LISTED, 0, cx)
	local index = plugin.kv.worktreeIndex
	same({ index[CHECKOUT].kind, index[CHECKOUT].owner, index[FEAT].kind }, { "checkout", "tern", "linked" }, "rows")
	plugin:tick(2000)
	cd(plugin, cx, CHECKOUT .. "/src")
	eq(lists(plugin), 0, "list runs for a cwd in an indexed checkout")
end)

test(
	"a cwd into a new worktree after a list --all whose callback Tern dropped for 120 s starts one list --all",
	function()
		local plugin, cx =
			Stub.scenario({ panes = { { pane = 1, tab = 1, cwd = "/home/u" } }, root = ROOT, start = true })
		local dropped = plugin:take("list")[1]
		eq(table.concat(dropped.argv, " ", 2), LIST_ALL_ARGV, "dropped run")
		dropped:respond(LISTED, 0, nil)
		plugin:tick(120001)
		cd(plugin, cx, "/wt/worktrees/app/new")
		eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list runs after the cwd")
		plugin:answer("list", LISTED, 0, cx)
		dropped:respond('{"root":"/wt/worktrees","worktrees":[]}', 0, cx)
		eq(plugin.kv.worktreeIndex[FEAT].branch, "feat", "entry after the late answer of the dropped run")
		eq(lists(plugin), 0, "list runs after the late answer")
	end
)

for _, lost in { "fails", "is dropped" } do
	test(`after a window_start list --all that {lost}, a refresh list --all remembers the root`, function()
		local plugin, cx = Stub.scenario({
			panes = { { pane = 1, tab = 1, cwd = FEAT .. "/src" } },
			kv = { worktreeIndex = { [FEAT] = { main = "/r/app", branch = "feat", changed = 3, owner = "tern" } } },
			start = true,
		})
		if lost == "fails" then
			plugin.handlers.focus({ pane = 1 }, cx)
			plugin:answer("list", LIST_FAILED, 1, cx)
			plugin:tick(2000)
		else
			plugin:take("list")[1]:respond(LISTED, 0, nil)
			plugin:tick(120001)
			plugin.handlers.focus({ pane = 1 }, cx)
		end
		plugin:answer("list", LISTED, 0, cx)
		eq(plugin.kv.worktreeRoot, ROOT, "remembered worktree root")
		plugin:tick(2000)
		cd(plugin, cx, ROOT .. "/app/new")
		eq(lists(plugin), 1, "list runs for a new worktree")
	end)
end

runner.cases({
	{ what = 'with root "/"', stdout = '{"root":"/","worktrees":[]}', status = 0 },
	{ what = "with no root", stdout = '{"worktrees":[]}', status = 0 },
	{ what = "with an error", stdout = LIST_FAILED, status = 1 },
}, function(case)
	local plugin = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = "/home/u" } },
		root = ROOT,
		start = true,
		answers = { { "list", case.stdout, case.status } },
	})
	eq(plugin.kv.worktreeRoot, ROOT, "kept worktree root")
end, function(case)
	return `a list --all answer {case.what} keeps the kept root`
end)

runner.cases({ 10, 0 }, function(gap)
	local plugin, cx = Stub.scenario({ fail = { new_tab = true }, start = true })
	plugin:tick(gap)
	plugin:pick_branch(cx, "b:x", Stub.OFFLINE)
	plugin:answer_create(cx, CREATED)
	plugin:answer("list", LISTED, 0, cx)
	eq(plugin.kv.worktreeIndex["/wt/worktrees/app/x"].branch, "x", "entry from the create answer")
	eq(plugin.kv.worktreeIndex[FEAT].branch, "feat", "entry from list")
end, function(gap)
	return `an entry from a create answer {gap} ms after a list --all started survives its answer`
end)

test("list --all rows without a string path or repo write no index entry", function()
	local plugin = started(
		"/home/u",
		'{"root":"/wt/worktrees","worktrees":['
			.. '{"path":"/wt/worktrees/app/norepo","branch":"x","changed":0},'
			.. '{"path":5,"repo":"/r/app","branch":"y","changed":0},'
			.. '{"path":"/wt/worktrees/app/feat","repo":"/r/app","branch":"feat","changed":0}]}'
	)
	local stored = plugin.kv.worktreeIndex
	eq(stored["/wt/worktrees/app/norepo"], nil, "entry of the row without repo")
	eq(stored[5], nil, "entry of the row with a number path")
	eq(stored[FEAT].main, "/r/app", "entry of the well-formed row")
end)

test("a remove deletes the index entry", function()
	local plugin, cx = started(FEAT .. "/src")
	Stub.remove(plugin, cx, FEAT, REMOVED)
	eq(plugin.kv.worktreeIndex[FEAT], nil, "removed entry")
	eq(plugin.kv.worktreeIndex[OMP].main, "/r/app", "other entry")
end)

test("a teardown from the close-tab picker deletes the index entry", function()
	local plugin, cx = started(FEAT .. "/src", nil, { files = { [FEAT .. "/.git"] = "" } })
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	Stub.pick(cx, "teardown", 1)
	plugin:answer("remove", REMOVED, 0, cx)
	eq(plugin.kv.worktreeIndex[FEAT] ~= nil, true, "entry after the dry run")
	plugin:answer("remove", REMOVED, 0, cx)
	eq(plugin.kv.worktreeIndex[FEAT], nil, "removed entry")
end)

-- Starts a window over the shared `kv`, with a pane in /r/app, and answers its `list --all` with LISTED.
local function window_over(kv: { [string]: any }): (Stub.Harness, any)
	local plugin, cx = started("/r/app", nil, { kv = kv, fail = { new_tab = true } })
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
	Stub.remove(b, cxB, FEAT, REMOVED)
	eq(kv.worktreeIndex[FEAT], nil, "FEAT in kv after B's remove")
	eq(kv.worktreeIndex[X] ~= nil, true, "X in kv after B's remove")
	local host = Stub.load({ file = "host.luau", env = Stub.ENV, kv = kv })
	local spawn: any = host.handlers.spawn
	local spec = spawn({ program = "/bin/zsh", args = { "-l" }, cwd = X .. "/src", env = {} })
	eq(spec ~= nil and spec.env.TERN_WT_PATH, X, "TERN_WT_PATH of a new shell in X")
end)

runner.finish()
