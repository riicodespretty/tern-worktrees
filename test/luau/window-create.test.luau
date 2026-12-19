--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local ROOT = "/wt/worktrees"
local WORKTREE = "/wt/worktrees/app/feat"
local CONFIG = Stub.fixture("config", { home = "/home/u" })
local BRANCHES = Stub.fixture("branches-offline", { repo = "/r/app" })
local CREATE_X_VARS = Stub.worktree_vars("x")
-- Counts the teardown pickers that a close of tab 2 opens, after the plugin made tab 2 from a `create` answer with
-- `owner`.
local function pickers_after_close_of_created_tab(owner: string): number
	local X = CREATE_X_VARS.worktree
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [X .. "/.git"] = "" }, kv = { worktreeRoot = ROOT } })
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer_create(cx, Stub.answer("create-created", CREATE_X_VARS, { owner = owner }))
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local before = #after.asked
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	return #after.asked - before
end

test("a create answer with owner tern makes a worktree tab, and owner omp does not", function()
	eq(pickers_after_close_of_created_tab("tern"), 1, "pickers after a close of the tab of owner tern")
	eq(pickers_after_close_of_created_tab("omp"), 0, "pickers after a close of the tab of owner omp")
end)

test("a create answer with kind checkout writes kind checkout to the worktree index", function()
	local X = CREATE_X_VARS.worktree
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [X .. "/.git"] = "" }, kv = { worktreeRoot = ROOT } })
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer_create(cx, Stub.fixture("create-checkout", CREATE_X_VARS))
	local entry = plugin.kv.worktreeIndex[X]
	eq(entry.kind, "checkout", "kind of the created entry")
	eq(entry.owner, "tern", "owner of the created entry")
	eq(entry.branch, "x", "branch of the created entry")
end)

-- Picks `main` in the branch picker of a window with pane 1 in `cwd`, a dir of /r/app, then answers the `create` with
-- the main checkout of /r/app and the `resolve` after it.
local function create_main_checkout(cwd: string): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = cwd } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { ["/r/app/.git"] = "" }, kv = { worktreeRoot = ROOT } })
	local resolved = `\{"repos":[\{"dir":"{cwd}","root":"/r/app","name":"app"}]}`
	plugin:pick_branch(cx, "b:main", BRANCHES, resolved)
	plugin:answer_create(cx, Stub.fixture("create-main-checkout", { repo = "/r/app" }), resolved)
	return plugin, cx
end

-- The last toast of `cx` as `level title · detail`.
local function last_toast(cx: any): string
	local t = cx.toasts[#cx.toasts]
	return `{t.level} {t.title} · {t.detail}`
end

-- Closes `tab`, with one pane left in /tmp, and checks that the close runs no `config` and opens no picker.
local function expect_no_close_picker(plugin: Stub.Harness, tab: number)
	local after = Stub.cx({ { pane = 3, tab = 3, cwd = "/tmp" } }, 3)
	local configs = #plugin:pending("config")
	plugin.handlers.tab_closed({ tab = tab }, after)
	eq(#plugin:pending("config"), configs, "config calls after the close")
	eq(#after.asked, 0, "pickers after the close")
end

test("a create answer with owner main focuses the tab of the main checkout and writes no index entry", function()
	local plugin, cx = create_main_checkout("/r/app")
	eq(table.concat(cx.effects, "; "), "focus 1", "effects")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(last_toast(cx), "success Opened main checkout · /r/app", "toast")
	eq(plugin.overrides.close_tab(cx), false, "close_tab result")
	expect_no_close_picker(plugin, 1)
end)

test("a create answer with owner main opens a tab for the main checkout when no tab shows it", function()
	local plugin, cx = create_main_checkout(WORKTREE)
	eq(table.concat(cx.effects, "; "), "new_tab → tab 2, pane 2; name_tab 2 main", "effects")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(last_toast(cx), "success Opened main checkout · /r/app", "toast")
	expect_no_close_picker(plugin, 2)
end)

test("the Carly create export replies with the main checkout answer and writes no index entry", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
	local call = Stub.call()
	plugin.exports.create("/r/app", "main", nil, cx, call)
	plugin:answer_create(cx, Stub.fixture("create-main-checkout", { repo = "/r/app" }))
	local replied = call.replies[1]
	eq(replied ~= nil and `{replied.owner} {replied.path} {replied.status}`, "main /r/app reused", "reply")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(table.concat(cx.effects, "; "), "focus 1", "effects")
end)

-- The argv that each Carly export sends, and the argv with each optional flag that the export takes.
for _, case in
	{
		{
			what = "create export passes the branch as one --branch=<name> argument",
			verb = "create",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.create("/r/app", "-x", nil, cx, Stub.call())
			end,
			argv = Stub.argv("create-branch", { repo = "/r/app", branch = "-x" }),
		},
		{
			what = "create export with new true adds --new",
			verb = "create",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.create("/r/app", "y", true, cx, Stub.call())
			end,
			argv = Stub.argv("create-branch-new", { repo = "/r/app", branch = "y" }),
		},
		{
			what = "list export sends list",
			verb = "list",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.list(cx, Stub.call())
			end,
			argv = Stub.argv("list", {}),
		},
		{
			what = "remove export sends remove",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, cx, Stub.call())
			end,
			argv = Stub.argv("remove", { worktree = WORKTREE }),
		},
		{
			what = "remove export with force true adds --force",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, true, cx, Stub.call())
			end,
			argv = Stub.argv("remove-force", { worktree = WORKTREE }),
		},
		{
			what = "remove export with closeBusyTabs true adds --close-busy-tabs",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, true, cx, Stub.call())
			end,
			argv = Stub.argv("remove-close-busy-tabs", { worktree = WORKTREE }),
		},
		{
			what = "remove export with closeBusyTabs false sends remove",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, false, cx, Stub.call())
			end,
			argv = Stub.argv("remove", { worktree = WORKTREE }),
		},
		{
			what = "remove export with the string true as closeBusyTabs sends remove",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, "true", cx, Stub.call())
			end,
			argv = Stub.argv("remove", { worktree = WORKTREE }),
		},
		{
			what = "remove export with force and closeBusyTabs true adds both flags",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, true, true, cx, Stub.call())
			end,
			argv = Stub.argv("remove-force-close-busy-tabs", { worktree = WORKTREE }),
		},
	}
do
	test(`the Carly {case.what}`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
		local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
		case.run(plugin, cx)
		eq(plugin:pending_line(case.verb), case.argv, `{case.verb} argv`)
	end)
end

-- A `branches` answer where the main checkout holds feat, the head branch of pull request 7, and a worktree holds x.
local CHECKOUTS = Stub.answer("branches", Stub.worktree_vars("x"), function(answer: any)
	answer.branches = { "main", "feat", "x" }
	answer.prs[1].title, answer.prs[1].branch = "T", "feat"
	answer.worktrees[1].branch = "feat"
end)

-- The `level title` of the last toast after `start` runs the pending `create` of a window with pane 1 in /r/app.
local function progress_toast(start: (plugin: Stub.Harness, cx: any) -> ()): string
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
	start(plugin, cx)
	eq(#plugin:pending("create"), 1, "create calls")
	local t = cx.toasts[#cx.toasts]
	return `{t.level} {t.title}`
end

-- Picks the item `id` in the branch picker of /r/app with CHECKOUTS.
local function pick(id: string): (plugin: Stub.Harness, cx: any) -> ()
	return function(plugin, cx)
		plugin:pick_branch(cx, id, CHECKOUTS)
	end
end

-- Runs the worktree row `title` of /r/app with CHECKOUTS.
local function run_row(title: string): (plugin: Stub.Harness, cx: any) -> ()
	return function(plugin, cx)
		plugin.handlers.cwd({ pane = 1, path = "/r/app" }, cx)
		plugin:answer("resolve", Stub.RESOLVED, 0, cx)
		plugin:answer("branches", CHECKOUTS, 0, cx)
		for _, spec in plugin.commands do
			if spec.group == "Worktrees" and spec.title == title then
				spec.run(cx)
			end
		end
	end
end

-- Picks x in the branch picker of /r/app with CHECKOUTS. Answers the `create` call with `create-elsewhere`, then
-- picks Relocate in the picker that follows.
local function relocate(plugin: Stub.Harness, cx: any)
	pick("b:x")(plugin, cx)
	plugin:answer("create", Stub.fixture("create-elsewhere", Stub.ELSEWHERE_VARS), 1, cx)
	local picker = cx.asked[#cx.asked]
	picker.next(Stub.item(picker, "relocate"), nil, cx)
end

for _, case in
	{
		{
			what = "the branch of the main checkout in the branch picker",
			start = pick("b:feat"),
			toast = "info Opening main checkout…",
		},
		{
			what = "a pull request of that branch in the branch picker",
			start = pick("pr:7"),
			toast = "info Opening main checkout…",
		},
		{
			what = "the worktree row of that branch",
			start = run_row("app: feat"),
			toast = "info Opening main checkout…",
		},
		{
			what = "the worktree row of that pull request",
			start = run_row("app: #7 T"),
			toast = "info Opening main checkout…",
		},
		{ what = "a branch with a worktree", start = pick("b:x"), toast = "info Reusing worktree x…" },
		{ what = "a branch with no checkout", start = pick("b:main"), toast = "info Creating worktree main…" },
		{ what = "a branch after the Relocate pick", start = relocate, toast = "info Relocating worktree x…" },
	}
do
	test(`a create of {case.what} toasts "{case.toast}" before the answer`, function()
		eq(progress_toast(case.start), case.toast, "progress toast")
	end)
end

runner.finish()
